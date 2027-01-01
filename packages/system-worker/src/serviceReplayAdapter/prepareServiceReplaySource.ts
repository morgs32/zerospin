import { validateScheduledActorAccess } from '@zerospin/core/actor/ActorAccessSchema';
import {
  DownFactsSchema,
  ScheduledReplayFactsSchema,
  prepareDownFacts,
  prepareScheduledDownFacts,
} from '@zerospin/core/actor/adaptActorFacts';
import { decodeScheduledActorIdentity } from '@zerospin/core/actor/decodeScheduledActorIdentity';
import { AdmittedServiceOriginalSchema } from '@zerospin/core/contracts/CommandSchema';
import { adaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/adaptPayload/adaptPayload';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { isNonExternalContract } from '@zerospin/core/contracts/make/constructContractRelease';
import { payloadHistory } from '@zerospin/core/contracts/payloadHistory';
import { resolveContractVersion } from '@zerospin/core/contracts/resolveContractVersion';
import { withCommandEvaluationClock } from '@zerospin/core/contracts/withCommandEvaluationClock';
import { executionContracts } from '@zerospin/core/declaration/executionContracts';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError } from '@zerospin/error';
import { runSynchronousExit } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { validateContinuationGrant } from '../commandOperations/validateContinuationGrant.js';
import {
  findOriginalSystemContract,
  usesReleaseGrant,
} from '../ownerOperations/findOriginalSystemContract.js';

import {
  validateServiceReplayActor,
  validateServiceReplayDecision,
} from './validateServiceReplayOriginal.js';

export {
  validateServiceReplayActor,
  validateServiceReplayDecision,
} from './validateServiceReplayOriginal.js';

export const ServiceReplaySourceRequestSchema = Schema.Struct({
  command: Schema.toType(AdmittedServiceOriginalSchema),
  receivingActorVersion: Schema.NullOr(VersionSchema),
  receivingContractVersion: Schema.NullOr(VersionSchema),
});

export const PreparedServiceReplayInputSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Prepared'),
    sourceHasExtension: Schema.Boolean,
    sourcePayload: Schema.Record(Schema.String, Schema.Unknown),
    adaptedPayload: Schema.String,
    downFacts: Schema.NullOr(DownFactsSchema),
    scheduledFacts: Schema.optionalKey(ScheduledReplayFactsSchema),
    actorClaims: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  Schema.Struct({ _tag: Schema.Literal('Unsupported') }),
  Schema.Struct({
    _tag: Schema.Literal('ActorAdapterRefused'),
    actorVersion: VersionSchema,
  }),
  Schema.Struct({ _tag: Schema.Literal('Denied') }),
]);

export type IPreparedServiceReplayInput =
  typeof PreparedServiceReplayInputSchema.Type;

/** Verify the exact source grant and prepare the encoded payload for the receiving release. */
export function prepareServiceReplaySource(
  release: IAnyServiceRelease,
  request: typeof ServiceReplaySourceRequestSchema.Type,
) {
  const { command, receivingContractVersion, receivingActorVersion } = request;
  const preparation = Effect.gen(function* () {
    yield* validateServiceReplayDecision(command);
    yield* validateContinuationGrant({ release, command });
    const actorReplay =
      'actorName' in command
        ? yield* validateServiceReplayActor(release, command)
        : undefined;
    let scheduledContract;
    let scheduledFacts;
    if ('schedule' in command) {
      const actor = release.actors[command.schedule.actorName];
      if (!actor || actor.version !== command.schedule.actorVersion) {
        return yield* makeZerospinError('actor-version-unsupported');
      }
      const identity = yield* decodeScheduledActorIdentity(
        actor,
        command.schedule,
      );
      if (command.actorAccess?._tag === 'Authorized') {
        const down = yield* Effect.result(
          prepareScheduledDownFacts(
            actor,
            receivingActorVersion,
            identity,
            command.actorAccess.access,
          ),
        );
        if (down._tag === 'Failure') {
          if (
            down.failure === DownAdapterRefused &&
            receivingActorVersion !== null
          ) {
            return {
              _tag: 'ActorAdapterRefused',
              actorVersion: receivingActorVersion,
            } as const;
          }
          return yield* Effect.fail(down.failure);
        }
        scheduledFacts = {
          identity: command.schedule.identity,
          down: down.success,
        };
      }
      yield* validateScheduledActorAccess(
        actor.accessSchema,
        command.actorAccess,
      );
      scheduledContract = actor.scheduledContracts?.[command.commandName];
      if (!scheduledContract) {
        return yield* makeZerospinError('service-command-actor-forbidden');
      }
    }
    // The stable ServiceChain already validated the Agent grant at admission.
    const contract =
      scheduledContract ??
      actorReplay?.contract ??
      (usesReleaseGrant(command)
        ? findOriginalSystemContract(release, command)
        : executionContracts(release)[command.commandName]);
    if (
      command.serviceName !== release.name ||
      command.serviceVersion !== release.version ||
      contract === undefined ||
      !isNonExternalContract(contract) ||
      contract.version !== command.contractVersion
    ) {
      return yield* makeZerospinError('service-replay-adapter-source-invalid');
    }
    if (command.actorAccess?._tag === 'ActorAccessDenied') {
      return { _tag: 'Denied' } as const;
    }
    const actorClaims = actorReplay?.actorClaims;
    const sourcePayload =
      actorReplay === undefined
        ? yield* decodeAndAdaptPayload(contract, { command })
        : actorReplay.sourcePayload;
    let adaptedPayload = command.payload;
    if (
      receivingContractVersion !== null &&
      receivingContractVersion < command.contractVersion
    ) {
      if (
        resolveContractVersion(contract, receivingContractVersion) === undefined
      ) {
        return { _tag: 'Unsupported' } as const;
      }
      const adapted = yield* adaptPayload(contract, {
        fromVersion: command.contractVersion,
        toVersion: receivingContractVersion,
        payload: sourcePayload,
        history: payloadHistory(command, actorClaims),
      });
      adaptedPayload = yield* encodePayload(contract, {
        version: receivingContractVersion,
        payload: adapted,
      });
    }
    const downFacts = yield* Effect.result(
      prepareDownFacts({
        actor: actorReplay?.actor,
        original: actorClaims,
        originalAccess: actorReplay?.originalAccess,
        receivingActorVersion:
          receivingContractVersion === null ? null : receivingActorVersion,
      }),
    );
    if (downFacts._tag === 'Failure') {
      if (
        downFacts.failure === DownAdapterRefused &&
        receivingActorVersion !== null
      ) {
        return {
          _tag: 'ActorAdapterRefused',
          actorVersion: receivingActorVersion,
        } as const;
      }
      return yield* Effect.fail(downFacts.failure);
    }
    return {
      _tag: 'Prepared',
      sourceHasExtension: release.extensions[command.commandName] !== undefined,
      // A recognized failure is an Error instance. Preserve the original wire
      // input and let the receiving release decode it with its own codec.
      sourcePayload:
        command.origin === 'continuation'
          ? Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject))(
              command.payload,
            )
          : sourcePayload,
      adaptedPayload,
      ...(scheduledFacts ? { scheduledFacts } : {}),
      actorClaims: actorClaims ?? null,
      downFacts: downFacts.success,
    } satisfies IPreparedServiceReplayInput;
  }).pipe(
    Effect.catchIf(
      failure => failure === DownAdapterRefused,
      () => Effect.succeed({ _tag: 'Unsupported' } as const),
    ),
  );
  return runSynchronousExit(
    command.outcome === null
      ? preparation
      : withCommandEvaluationClock(preparation, command.outcome.finalizedAt),
    Effect.runSyncExit,
  );
}
