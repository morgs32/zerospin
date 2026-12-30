import { receivingActorFacts } from '@zerospin/core/actor/adaptActorFacts';
import type { ServiceChainedCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import {
  isNonExternalContract,
  isServiceContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import { payloadHistory } from '@zerospin/core/contracts/payloadHistory';
import { prepareServiceInvocation } from '@zerospin/core/contracts/prepare/prepareServiceInvocation';
import { resolveContractVersion } from '@zerospin/core/contracts/resolveContractVersion';
import { findExecutionPredecessor } from '@zerospin/core/declaration/executionContracts';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { resolveServiceActorVersion } from '@zerospin/core/serviceActor/getServiceActorVersion';
import { System } from '@zerospin/core/system/System';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { validateContinuationGrant } from '@zerospin/system-worker/commandOperations/validateContinuationGrant';
import { findOriginalSystemContract } from '@zerospin/system-worker/ownerOperations/findOriginalSystemContract';
import {
  type IPreparedServiceReplayInput,
  validateServiceReplayActor,
} from '@zerospin/system-worker/serviceReplayAdapter/prepareServiceReplaySource';
import { decodeAndValidateActorClaims } from '@zerospin/system-worker/ServiceVersionRepo/utils/decodeAndValidateActorClaims';
import { findServiceExecutionContract } from '@zerospin/system-worker/ServiceVersionRepo/utils/findServiceExecutionContract';

import { resolveSupportedServiceContract } from './resolveSupportedServiceContract.js';

/** Resolve and prepare an ordinary command invocation. */
export const resolveServiceExecution = makeFn(
  'ServiceVersionRepo.resolveServiceExecution',
)(function* (
  command: typeof ServiceChainedCommandSchema.Type,
  executionRelease: IAnyServiceRelease,
  preparedReplayInput?: IPreparedServiceReplayInput,
  originalActorClaims?: Readonly<Record<string, unknown>>,
) {
  if (executionRelease.name !== command.serviceName) {
    return yield* makeZerospinError('service-version-unsupported');
  }
  const executionContract = findServiceExecutionContract(
    executionRelease,
    command,
  );
  const originalAccess =
    command.actorAccess?._tag === 'Authorized'
      ? command.actorAccess.access
      : undefined;
  const receivingActor =
    command.kind === 'actor'
      ? executionRelease.actors[command.actorName]
      : undefined;
  if (preparedReplayInput !== undefined) {
    return yield* resolvePreparedServiceReplay({
      command,
      executionContract,
      receivingActor,
      originalAccess,
      preparedReplayInput,
    });
  }
  const system = yield* System;
  const serviceRegistry = system.services[command.serviceName]?.releases ?? {};
  const originatingRelease = serviceRegistry[command.serviceVersion];
  const replay = command.serviceVersion !== executionRelease.version;
  const originalActor =
    replay && command.kind === 'actor' && originatingRelease !== undefined
      ? yield* validateServiceReplayActor(originatingRelease, command)
      : undefined;
  if (replay && command.kind === 'actor' && originalActor === undefined) {
    return yield* makeZerospinError('service-version-unsupported');
  }
  const continuationContract = yield* validateContinuationGrant({
    release:
      originatingRelease ??
      (command.kind === 'continuation'
        ? findExecutionPredecessor(executionRelease, command.serviceVersion)
        : undefined),
    command,
  });
  if (
    executionRelease.extensions[command.commandName] &&
    originatingRelease === undefined
  ) {
    return yield* makeZerospinError('service-version-unsupported');
  }
  const sourceContract =
    originalActor?.contract ??
    (command.kind === 'system'
      ? findOriginalSystemContract(
          originatingRelease ??
            findExecutionPredecessor(executionRelease, command.serviceVersion),
          command,
        )
      : (continuationContract ??
        resolveSupportedServiceContract(serviceRegistry, command)));
  if (sourceContract === undefined) {
    return yield* makeZerospinError('service-contract-version-unsupported');
  }
  const actor =
    command.kind === 'actor' && originalActor === undefined
      ? yield* resolveServiceActorVersion(serviceRegistry, {
          actorName: command.actorName,
          actorVersion: command.actorVersion,
        })
      : undefined;
  const actorClaims =
    originalActor?.actorClaims ??
    originalActorClaims ??
    (yield* decodeAndValidateActorClaims(command, actor));
  if (
    !isServiceContract(sourceContract) ||
    !isNonExternalContract(sourceContract)
  ) {
    return yield* makeZerospinError('external-contract-kind-mismatch');
  }
  const decodedPayload =
    originalActor === undefined
      ? yield* decodeAndAdaptPayload(sourceContract, { command })
      : originalActor.sourcePayload;
  if (
    !executionContract ||
    !resolveContractVersion(executionContract, command.contractVersion)
  ) {
    return yield* makeZerospinError('service-contract-unsupported');
  }
  const invocation = yield* prepareServiceInvocation({
    contract: executionContract,
    command: { ...command, payload: decodedPayload },
    history: replay ? payloadHistory(command, actorClaims) : undefined,
  });
  const receivingFacts =
    command.kind === 'actor' && replay
      ? yield* receivingActorFacts({
          actor: receivingActor,
          source: originalActor?.actor,
          fromVersion: command.actorVersion,
          original: actorClaims,
          originalAccess,
          contract: executionContract,
          payload: invocation.payload,
        })
      : { actorClaims, access: originalAccess };
  return {
    executionContract,
    ...receivingFacts,
    invocation,
    sourceHasExtension:
      originatingRelease?.extensions[command.commandName] !== undefined,
  };
});

/** Resolve a pinned original using the receiving release's declarations. */
function* resolvePreparedServiceReplay(props: {
  command: typeof ServiceChainedCommandSchema.Type;
  executionContract: ReturnType<typeof findServiceExecutionContract>;
  receivingActor: IAnyServiceRelease['actors'][string] | undefined;
  originalAccess: Readonly<Record<string, unknown>> | undefined;
  preparedReplayInput: IPreparedServiceReplayInput;
}) {
  const {
    command,
    executionContract,
    receivingActor,
    originalAccess,
    preparedReplayInput,
  } = props;
  const reverseActorVersion =
    executionContract !== undefined &&
    command.kind === 'actor' &&
    receivingActor !== undefined &&
    command.actorVersion > receivingActor.version
      ? receivingActor.version
      : undefined;
  if (preparedReplayInput._tag === 'ActorAdapterRefused') {
    return yield* makeZerospinError(
      originalAccess !== undefined &&
        preparedReplayInput.actorVersion === reverseActorVersion
        ? 'service-contract-unsupported'
        : 'service-replay-prepared-input-invalid',
    );
  }
  if (preparedReplayInput._tag === 'Denied') {
    return yield* makeZerospinError('service-replay-prepared-input-invalid');
  }
  if (preparedReplayInput._tag === 'Unsupported') {
    if (
      executionContract === undefined ||
      command.contractVersion <= executionContract.version
    ) {
      return yield* makeZerospinError('service-replay-prepared-input-invalid');
    }
    return yield* makeZerospinError('service-contract-unsupported');
  }
  if (
    command.kind === 'continuation' &&
    preparedReplayInput.adaptedPayload !== command.payload
  ) {
    return yield* makeZerospinError('command-continuation-unregistered');
  }
  const actorClaims = preparedReplayInput.actorClaims ?? undefined;
  if (
    'claims' in command !== (actorClaims !== undefined) ||
    (reverseActorVersion === undefined &&
      preparedReplayInput.downFacts !== null) ||
    (executionContract !== undefined &&
      command.contractVersion <= executionContract.version &&
      preparedReplayInput.adaptedPayload !== command.payload)
  ) {
    return yield* makeZerospinError('service-replay-prepared-input-invalid');
  }
  if (executionContract === undefined) {
    return yield* makeZerospinError('service-contract-unsupported');
  }
  if (
    command.contractVersion < executionContract.version &&
    resolveContractVersion(executionContract, command.contractVersion) ===
      undefined
  ) {
    return yield* makeZerospinError('service-contract-unsupported');
  }
  const payload = yield* decodeAndAdaptPayload(executionContract, {
    history: payloadHistory(command, actorClaims),
    command: {
      commandName: command.commandName,
      contractVersion: Math.min(
        command.contractVersion,
        executionContract.version,
      ),
      payload: preparedReplayInput.adaptedPayload,
    },
  });
  const receivingFacts =
    command.kind === 'actor'
      ? yield* receivingActorFacts({
          actor: receivingActor,
          fromVersion: command.actorVersion,
          original: actorClaims,
          originalAccess,
          downFacts: preparedReplayInput.downFacts,
          contract: executionContract,
          payload,
        })
      : undefined;
  return {
    sourceHasExtension: preparedReplayInput.sourceHasExtension,
    executionContract,
    actorClaims: receivingFacts?.actorClaims,
    access: receivingFacts?.access,
    invocation: {
      contract: executionContract,
      command: {
        ...command,
        payload:
          command.kind === 'continuation'
            ? payload
            : preparedReplayInput.sourcePayload,
      },
      payload,
    },
  };
}
