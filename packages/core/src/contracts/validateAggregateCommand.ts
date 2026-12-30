import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { guardAccess } from '../actor/ActorAccessSchema.ts';
import { guardFacts } from '../actor/Unrecorded.ts';
import type { IAnyAggregateRelease } from '../aggregate/types.ts';
import type { IDb } from '../drizzle/types.ts';
import { runAuthoredCallback } from '../execution/runAuthoredCallback.ts';
import { resolveModels } from '../models/selectionModels.ts';

import { validateFailure } from './failureCodec.ts';
import { makeContractReadDb } from './make/makeContractReadDb.ts';
import { supportsAggregateInput } from './selectionCommand.ts';
import type { IAggregateCommand, IContractRelease } from './types.ts';

/** Run the Actor guard and bind the selection for the shared reads and writes. */
export const validateAggregateCommand = Effect.fn('validateAggregateCommand')(
  function* (props: {
    aggregateRelease: IAnyAggregateRelease;
    command: IAggregateCommand;
    contract: IContractRelease;
    db: Readonly<Pick<IDb, 'query'>>;
    payload: unknown;
    // The receiving guard can consume historical fields marked Unrecorded.
    actorAccess?:
      | {
          readonly _tag: 'Authorized';
          readonly access: Readonly<Record<string, unknown>>;
        }
      | { readonly _tag: 'ActorAccessDenied' }
      | undefined;
    claims: Readonly<Record<string, unknown>> | undefined;
  }) {
    const {
      aggregateRelease,
      command,
      contract,
      db,
      payload,
      claims,
      actorAccess,
    } = props;
    if (!supportsAggregateInput(aggregateRelease, command, payload)) {
      return yield* makeZerospinError('aggregate-contract-unsupported');
    }
    const actorName = command.kind === 'actor' ? command.actorName : undefined;
    const { aggregateId } = command;
    if (actorName === undefined) return;
    const { serviceModels } = resolveModels(aggregateRelease);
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
              serviceModels,
            }),
            aggregateId,
            payload,
            ...(actor.authentication
              ? {
                  identity: guardFacts(identity),
                  claims: guardFacts(claims?.claims),
                  ...guardAccess(
                    actor.accessSchema,
                    actorAccess?._tag === 'Authorized'
                      ? actorAccess.access
                      : undefined,
                  ),
                }
              : {}),
            failures: contract.failures,
          }) ?? Effect.void,
      ),
      code: 'aggregate-guard-failed',
      validateBusinessFailure: failure => validateFailure(contract, failure),
    });
    return { actor, identity: { ...identity, aggregateId }, serviceModels };
  },
);
