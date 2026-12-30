import {
  DownFactsSchema,
  prepareDownFacts,
} from '@zerospin/core/actor/adaptActorFacts';
import { EncodedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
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
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { makeZerospinError } from '@zerospin/error';
import { runSynchronousExit } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { validateContinuationGrant } from '../commandOperations/validateContinuationGrant.js';
import { findOriginalSystemContract } from '../ownerOperations/findOriginalSystemContract.js';
import { decodeAndValidateActorClaims } from '../ServiceVersionRepo/utils/decodeAndValidateActorClaims.js';

export const ServiceReplaySourceRequestSchema = Schema.Struct({
  command: EncodedServiceCommandSchema,
  receivingActorVersion: Schema.NullOr(VersionSchema),
  receivingContractVersion: Schema.NullOr(VersionSchema),
  finalizedAt: Schema.Date,
});

export const PreparedServiceReplayInputSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Prepared'),
    sourceHasExtension: Schema.Boolean,
    sourcePayload: Schema.Record(Schema.String, Schema.Unknown),
    adaptedPayload: Schema.String,
    downFacts: Schema.NullOr(DownFactsSchema),
    actorClaims: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
  }),
  Schema.Struct({ _tag: Schema.Literal('Unsupported') }),
]);

export type IPreparedServiceReplayInput =
  typeof PreparedServiceReplayInputSchema.Type;

/** Verify the exact source grant and prepare the encoded payload for the receiving release. */
export function prepareServiceReplaySource(
  release: IAnyServiceRelease,
  request: typeof ServiceReplaySourceRequestSchema.Type,
) {
  const {
    command,
    receivingContractVersion,
    receivingActorVersion,
    finalizedAt,
  } = request;
  const preparation = Effect.gen(function* () {
    yield* validateContinuationGrant({ release, command });
    const actor =
      command.kind === 'actor' ? release.actors[command.actorName] : undefined;
    // The stable ServiceChain already validated the Agent grant at admission.
    const contract =
      command.kind === 'actor'
        ? actor?.version === command.actorVersion
          ? actor.contracts[command.commandName]
          : undefined
        : command.kind === 'system'
          ? findOriginalSystemContract(release, command)
          : executionContracts(release)[command.commandName];
    if (
      command.serviceName !== release.name ||
      command.serviceVersion !== release.version ||
      contract === undefined ||
      !isNonExternalContract(contract) ||
      contract.version !== command.contractVersion
    ) {
      return yield* makeZerospinError('service-replay-adapter-source-invalid');
    }
    const actorClaims = yield* decodeAndValidateActorClaims(command, actor);
    const sourcePayload = yield* decodeAndAdaptPayload(contract, { command });
    if (actor && actorClaims) {
      yield* validateIdentityPayload({
        actor,
        contract,
        claims: actorClaims,
        payload: sourcePayload,
        requireBindings: false,
      });
    }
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
    return {
      _tag: 'Prepared',
      sourceHasExtension: release.extensions[command.commandName] !== undefined,
      // A recognized failure is an Error instance. Preserve the original wire
      // input and let the receiving release decode it with its own codec.
      sourcePayload:
        command.kind === 'continuation'
          ? Schema.decodeUnknownSync(Schema.fromJsonString(Schema.JsonObject))(
              command.payload,
            )
          : sourcePayload,
      adaptedPayload,
      actorClaims: actorClaims ?? null,
      downFacts: yield* prepareDownFacts({
        actor,
        original: actorClaims,
        receivingActorVersion:
          receivingContractVersion === null ? null : receivingActorVersion,
      }),
    } satisfies IPreparedServiceReplayInput;
  }).pipe(
    Effect.catchIf(
      failure => failure === DownAdapterRefused,
      () => Effect.succeed({ _tag: 'Unsupported' } as const),
    ),
  );
  return runSynchronousExit(
    withCommandEvaluationClock(preparation, finalizedAt),
    Effect.runSyncExit,
  );
}
