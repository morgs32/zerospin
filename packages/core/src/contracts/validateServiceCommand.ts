import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { guardAccess, type IActorAccess } from '../actor/ActorAccessSchema.ts';
import { actorOwnerModels } from '../actor/actorOwnerModels.ts';
import { decodeScheduledActorIdentity } from '../actor/decodeScheduledActorIdentity.ts';
import { guardFacts } from '../actor/Unrecorded.ts';
import type { IDb } from '../drizzle/types.ts';
import { runAuthoredCallback } from '../execution/runAuthoredCallback.ts';
import { resolveModels } from '../models/selectionModels.ts';
import type { IAnyServiceRelease } from '../service/types.ts';

import { validateFailure } from './failureCodec.ts';
import { makeContractReadDb } from './make/makeContractReadDb.ts';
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
    scheduledIdentity?: Readonly<Record<string, unknown>> | undefined;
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
      scheduledIdentity,
    } = props;
    const schedule = 'schedule' in command ? command.schedule : undefined;
    const actorName =
      'actorName' in command ? command.actorName : schedule?.actorName;
    if (actorName === undefined) {
      return;
    }
    const actor = serviceRelease.actors[actorName];
    if (actor === undefined) {
      return yield* makeZerospinError('service-command-actor-forbidden');
    }
    const { aggregateModels } = resolveModels(serviceRelease);
    const identity = schedule
      ? (scheduledIdentity ??
        (yield* decodeScheduledActorIdentity(actor, schedule)))
      : actor.authentication
        ? claims?.identity
        : {};
    if (!Schema.is(Schema.Record(Schema.String, Schema.Unknown))(identity)) {
      return yield* makeZerospinError('service-command-claims-invalid');
    }
    yield* runAuthoredCallback({
      program: Effect.suspend(
        () =>
          actor.guards[contract.commandName]?.({
            db: makeContractReadDb({
              db,
              models: actorOwnerModels(actor),
              aggregateModels,
              queryDb: actor.db,
            }),
            payload,
            ...(actor.authentication || schedule
              ? {
                  identity: guardFacts(identity),
                  ...(schedule ? {} : { claims: guardFacts(claims?.claims) }),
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
    // The open's snapshot is selected separately from the initializer's owner command.
    if (command.origin === 'initialization' || schedule) return;
    return { actor, identity, aggregateModels };
  },
);
