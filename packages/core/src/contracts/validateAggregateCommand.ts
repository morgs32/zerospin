import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { guardAccess, type IActorAccess } from '../actor/ActorAccessSchema.ts';
import { guardFacts } from '../actor/Unrecorded.ts';
import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IDb } from '../drizzle/types.ts';
import { runAuthoredCallback } from '../execution/runAuthoredCallback.ts';

import { validateFailure } from './failureCodec.ts';
import { makeContractReadDb } from './make/makeContractReadDb.ts';
import type { IContractRelease } from './types.ts';

/** Run the Actor guard and bind the selection for the shared reads and writes. */
export const validateAggregateCommand = Effect.fn('validateAggregateCommand')(
  function* (props: {
    aggregateRelease: IAnyAggregateRelease;
    actorName: string | undefined;
    contract: IContractRelease;
    db: Readonly<Pick<IDb, 'query'>>;
    aggregateId: string;
    payload: unknown;
    actorAccess?: IActorAccess | undefined;
    claims: Readonly<Record<string, unknown>> | undefined;
  }) {
    const {
      aggregateRelease,
      actorName,
      contract,
      db,
      aggregateId,
      payload,
      claims,
      actorAccess,
    } = props;
    if (actorName === undefined) return;
    const actor = aggregateRelease.actors[actorName];
    if (!actor) {
      return yield* makeZerospinError('aggregate-contract-unsupported');
    }
    const identity = actor.authentication
      ? yield* Schema.decodeUnknownEffect(
          Schema.Record(Schema.String, Schema.Unknown),
        )(claims?.identity).pipe(
          mapParseError({
            code: 'command-claims-unsupported',
            prefix: 'Invalid retained Actor identity',
          }),
        )
      : {};
    const guard = actor.guards[contract.commandName];
    yield* runAuthoredCallback({
      program: Effect.suspend(
        () =>
          guard?.({
            db: makeContractReadDb({
              db,
              models: actor.db.models,
            }),
            aggregateId,
            payload,
            ...(actor.authentication
              ? {
                  identity: guardFacts(identity),
                  claims: guardFacts(claims?.claims),
                  ...guardAccess(actorAccess),
                }
              : {}),
            failures: contract.failures,
          }) ?? Effect.void,
      ),
      code: 'aggregate-guard-failed',
      validateBusinessFailure: failure => validateFailure(contract, failure),
    });
    return { actor, identity: { ...identity, aggregateId } };
  },
);
