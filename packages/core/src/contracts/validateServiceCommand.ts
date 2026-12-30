import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { guardAccess, type IActorAccess } from '../actor/ActorAccessSchema.ts';
import { guardFacts } from '../actor/Unrecorded.ts';
import type { IDb } from '../drizzle/types.ts';
import { runAuthoredCallback } from '../execution/runAuthoredCallback.ts';
import { resolveModels } from '../models/selectionModels.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { validateFailure } from './failureCodec.ts';
import { makeContractReadDb } from './make/makeContractReadDb.ts';
import { supportsServiceInput } from './selectionCommand.ts';
import type { IServiceCommand, IServiceContractRelease } from './types.ts';

/** Run the resolved Actor’s guard and bind its selection for shared reads and writes. */
export const validateServiceCommand = Effect.fn('validateServiceCommand')(
  function* (props: {
    serviceRelease: IAnyServiceRelease;
    command: IServiceCommand;
    contract: IServiceContractRelease;
    db: Readonly<Pick<IDb, 'query'>>;
    payload: unknown;
    actorAccess?:
      | Exclude<IActorAccess, { _tag: 'Authorized' }>
      | { _tag: 'Authorized'; access: Readonly<Record<string, unknown>> }
      | undefined;
    claims: Readonly<Record<string, unknown>> | undefined;
  }) {
    const {
      serviceRelease,
      command,
      contract,
      db,
      payload,
      claims,
      actorAccess,
    } = props;
    if (!supportsServiceInput(serviceRelease, command, payload)) {
      return yield* makeZerospinError('service-contract-unsupported');
    }
    const actorName = command.kind === 'actor' ? command.actorName : undefined;
    if (actorName === undefined) {
      return;
    }
    const actor = serviceRelease.actors[actorName];
    if (actor === undefined) {
      return yield* makeZerospinError('service-command-actor-forbidden');
    }
    const { aggregateModels } = resolveModels(serviceRelease);
    const identity = actor.authentication ? claims?.identity : {};
    if (!Schema.is(Schema.Record(Schema.String, Schema.Unknown))(identity)) {
      return yield* makeZerospinError('service-command-claims-invalid');
    }
    yield* runAuthoredCallback({
      program: Effect.suspend(
        () =>
          actor.guards[contract.commandName]?.({
            db: makeContractReadDb({
              db,
              models: actor.db.models,
              aggregateModels,
              queryDb: actor.db,
            }),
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
      code: 'actor-guard-failed',
      validateBusinessFailure: failure =>
        validateFailure(contract, failure, 'actor'),
    });
    return { actor, identity, aggregateModels };
  },
);
