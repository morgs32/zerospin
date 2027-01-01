import { receivingActorFacts } from '@zerospin/core/actor/adaptActorFacts';
import type { AdmittedServiceOriginalSchema } from '@zerospin/core/contracts/CommandSchema';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import {
  isNonExternalContract,
  isServiceContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import { prepareServiceInvocation } from '@zerospin/core/contracts/prepare/prepareServiceInvocation';
import { resolveContractVersion } from '@zerospin/core/contracts/resolveContractVersion';
import { findExecutionPredecessor } from '@zerospin/core/declaration/executionContracts';
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { resolveServiceActorVersion } from '@zerospin/core/serviceActor/getServiceActorVersion';
import { System } from '@zerospin/core/system/System';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { validateContinuationGrant } from '@zerospin/system-worker/commandOperations/validateContinuationGrant';
import {
  findOriginalSystemContract,
  usesReleaseGrant,
} from '@zerospin/system-worker/ownerOperations/findOriginalSystemContract';
import {
  validateServiceReplayActor,
  type IPreparedServiceReplayInput,
} from '@zerospin/system-worker/serviceReplayAdapter/prepareServiceReplaySource';
import { decodeAndValidateActorClaims } from '@zerospin/system-worker/ServiceVersionRepo/utils/decodeAndValidateActorClaims';
import { findServiceExecutionContract } from '@zerospin/system-worker/ServiceVersionRepo/utils/findServiceExecutionContract';
import type * as Effect from 'effect/Effect';

import { resolveSupportedServiceContract } from './resolveSupportedServiceContract.js';

export type IPreparedReceivingServiceFacts = Effect.Success<
  ReturnType<typeof receivingActorFacts>
>;

/** Resolve and prepare an ordinary command invocation. */
export const resolveServiceExecution = makeFn(
  'ServiceVersionRepo.resolveServiceExecution',
)(function* (
  command: typeof AdmittedServiceOriginalSchema.Type,
  executionRelease: IAnyServiceRelease,
  preparedReplayInput?: IPreparedServiceReplayInput,
  originalActorClaims?: Readonly<Record<string, unknown>>,
  preparedReceivingFacts?: IPreparedReceivingServiceFacts,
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
    'actorName' in command
      ? executionRelease.actors[command.actorName]
      : undefined;
  if (preparedReplayInput !== undefined) {
    return yield* resolvePreparedServiceReplay({
      command,
      executionContract,
      receivingActor,
      originalAccess,
      preparedReplayInput,
      preparedReceivingFacts,
    });
  }
  const system = yield* System;
  const serviceRegistry = system.services[command.serviceName]?.releases ?? {};
  const originatingRelease = serviceRegistry[command.serviceVersion];
  const replay = command.serviceVersion !== executionRelease.version;
  const originalActor =
    replay && 'actorName' in command && originatingRelease !== undefined
      ? yield* validateServiceReplayActor(originatingRelease, command)
      : undefined;
  if (replay && 'actorName' in command && originalActor === undefined) {
    return yield* makeZerospinError('service-version-unsupported');
  }
  const continuationContract = yield* validateContinuationGrant({
    release:
      originatingRelease ??
      (command.origin === 'continuation'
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
    (usesReleaseGrant(command)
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
    'actorName' in command && originalActor === undefined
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
  const receivingFacts =
    'actorName' in command && replay
      ? yield* receivingActorFacts({
          actor: receivingActor,
          source: originalActor?.actor,
          fromVersion: command.actorVersion,
          original: actorClaims,
          originalAccess,
        })
      : { actorClaims, access: originalAccess, identity: undefined };
  const invocation = yield* prepareServiceInvocation({
    contract: executionContract,
    command: { ...command, payload: decodedPayload },
    identity: receivingFacts.identity,
  });
  if (replay && receivingActor && receivingFacts.actorClaims) {
    yield* validateIdentityPayload({
      actor: receivingActor,
      contract: executionContract,
      claims: receivingFacts.actorClaims,
      payload: invocation.payload,
      requireBindings: false,
    });
  }
  return {
    executionContract,
    actorClaims: receivingFacts.actorClaims,
    access: receivingFacts.access,
    invocation,
    sourceHasExtension:
      originatingRelease?.extensions[command.commandName] !== undefined,
  };
});

/** Resolve a pinned original using the receiving release's declarations. */
function* resolvePreparedServiceReplay(props: {
  command: typeof AdmittedServiceOriginalSchema.Type;
  executionContract: ReturnType<typeof findServiceExecutionContract>;
  receivingActor: IAnyServiceRelease['actors'][string] | undefined;
  originalAccess: Readonly<Record<string, unknown>> | undefined;
  preparedReplayInput: IPreparedServiceReplayInput;
  preparedReceivingFacts?: IPreparedReceivingServiceFacts | undefined;
}) {
  const {
    command,
    executionContract,
    receivingActor,
    originalAccess,
    preparedReplayInput,
    preparedReceivingFacts,
  } = props;
  const sourceActorVersion =
    'actorName' in command ? command.actorVersion : undefined;
  const receivingActorVersion =
    executionContract !== undefined &&
    sourceActorVersion !== undefined &&
    receivingActor !== undefined &&
    sourceActorVersion !== receivingActor.version
      ? receivingActor.version
      : undefined;
  const reverseActorVersion =
    sourceActorVersion !== undefined &&
    receivingActorVersion !== undefined &&
    sourceActorVersion > receivingActorVersion
      ? receivingActorVersion
      : undefined;
  if (preparedReplayInput._tag === 'ActorAdapterRefused') {
    return yield* makeZerospinError(
      originalAccess !== undefined &&
        preparedReplayInput.actorVersion === receivingActorVersion &&
        (reverseActorVersion !== undefined ||
          (executionContract !== undefined &&
            command.contractVersion > executionContract.version))
        ? 'service-contract-unsupported'
        : 'service-replay-prepared-input-invalid',
    );
  }
  if (
    preparedReplayInput._tag === 'Denied' ||
    preparedReplayInput._tag === 'AwaitingReceivingIdentity'
  ) {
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
    command.origin === 'continuation' &&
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
  const needsPreparedReceivingFacts =
    sourceActorVersion !== undefined &&
    receivingActorVersion !== undefined &&
    receivingActorVersion > sourceActorVersion &&
    executionContract.version < command.contractVersion;
  if (
    needsPreparedReceivingFacts !== (preparedReceivingFacts !== undefined) ||
    (needsPreparedReceivingFacts &&
      preparedReceivingFacts?.identity === undefined)
  ) {
    return yield* makeZerospinError('service-replay-prepared-input-invalid');
  }
  const receivingFacts =
    preparedReceivingFacts ??
    ('actorName' in command
      ? yield* receivingActorFacts({
          actor: receivingActor,
          fromVersion: command.actorVersion,
          original: actorClaims,
          originalAccess,
          downFacts: preparedReplayInput.downFacts,
        })
      : undefined);
  const payload = yield* decodeAndAdaptPayload(executionContract, {
    identity: receivingFacts?.identity,
    command: {
      commandName: command.commandName,
      contractVersion: Math.min(
        command.contractVersion,
        executionContract.version,
      ),
      payload: preparedReplayInput.adaptedPayload,
    },
  });
  if (receivingActor && receivingFacts?.actorClaims) {
    yield* validateIdentityPayload({
      actor: receivingActor,
      contract: executionContract,
      claims: receivingFacts.actorClaims,
      payload,
      requireBindings: false,
    });
  }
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
          command.origin === 'continuation'
            ? payload
            : preparedReplayInput.sourcePayload,
      },
      payload,
    },
  };
}
