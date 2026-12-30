import { prepareDownFacts } from '@zerospin/core/actor/adaptActorFacts';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { EncodedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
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
import { makeZerospinError } from '@zerospin/error';
import { runSynchronousExit } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { decodeAndValidateActorClaims } from '../AggregateVersionRepo/utils/decodeAndValidateActorClaims.js';
import type { IPreparedAggregateReplayPayload } from '../AggregateVersionRepo/utils/resolveAggregateExecution.js';
import { validateContinuationGrant } from '../commandOperations/validateContinuationGrant.js';
import { findOriginalSystemContract } from '../ownerOperations/findOriginalSystemContract.js';

export const AggregateReplaySourceRequestSchema = Schema.Struct({
  command: EncodedAggregateCommandSchema,
  receivingActorVersion: Schema.NullOr(VersionSchema),
  receivingContractVersion: Schema.NullOr(VersionSchema),
  finalizedAt: Schema.Date,
});
export type IAggregateReplaySourceRequest =
  typeof AggregateReplaySourceRequestSchema.Type;

/** Verify the original grant and actor claims before preparing input for replay. */
export function prepareAggregateReplaySource(
  release: IAnyAggregateRelease,
  request: IAggregateReplaySourceRequest,
) {
  const {
    command,
    finalizedAt,
    receivingContractVersion,
    receivingActorVersion,
  } = request;
  const preparation = Effect.gen(function* () {
    yield* validateContinuationGrant({ release, command });
    const actor =
      command.kind === 'actor' ? release.actors[command.actorName] : undefined;
    // The stable AggregateChain already validated the Agent grant at admission.
    const contract =
      command.kind === 'actor'
        ? actor?.version === command.actorVersion
          ? actor.contracts[command.commandName]
          : undefined
        : command.kind === 'system'
          ? findOriginalSystemContract(release, command)
          : executionContracts(release)[command.commandName];
    if (
      command.aggregateName !== release.name ||
      command.aggregateVersion !== release.version ||
      contract === undefined ||
      !isNonExternalContract(contract) ||
      contract.version !== command.contractVersion
    ) {
      return yield* makeZerospinError(
        'aggregate-replay-adapter-source-invalid',
      );
    }
    const actorClaims = yield* decodeAndValidateActorClaims(command, actor);
    const sourcePayload = yield* decodeAndAdaptPayload(contract, { command });
    if (actor && actorClaims) {
      yield* validateIdentityPayload({
        actor,
        contract,
        claims: actorClaims,
        payload: sourcePayload,
        requireBindings:
          command.kind === 'actor' && command.origin === 'session',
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
        return { _tag: 'Refused' } as const;
      }
      const payload = yield* adaptPayload(contract, {
        fromVersion: command.contractVersion,
        toVersion: receivingContractVersion,
        payload: sourcePayload,
        history: payloadHistory(command, actorClaims),
      });
      adaptedPayload = yield* encodePayload(contract, {
        version: receivingContractVersion,
        payload,
      });
    }
    return {
      _tag: 'Prepared',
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
      sourceHasExtension: release.extensions[command.commandName] !== undefined,
    } satisfies IPreparedAggregateReplayPayload;
  }).pipe(
    Effect.catchIf(
      failure => failure === DownAdapterRefused,
      () => Effect.succeed({ _tag: 'Refused' } as const),
    ),
  );
  return runSynchronousExit(
    withCommandEvaluationClock(preparation, finalizedAt),
    Effect.runSyncExit,
  );
}
