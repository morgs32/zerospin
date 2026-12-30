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
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import { resolveServiceActorVersion } from '@zerospin/core/serviceActor/getServiceActorVersion';
import { System } from '@zerospin/core/system/System';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { validateContinuationGrant } from '@zerospin/system-worker/commandOperations/validateContinuationGrant';
import { findOriginalSystemContract } from '@zerospin/system-worker/ownerOperations/findOriginalSystemContract';
import type { IPreparedServiceReplayInput } from '@zerospin/system-worker/serviceReplayAdapter/prepareServiceReplaySource';
import { decodeAndValidateActorClaims } from '@zerospin/system-worker/ServiceVersionRepo/utils/decodeAndValidateActorClaims';
import { findServiceExecutionContract } from '@zerospin/system-worker/ServiceVersionRepo/utils/findServiceExecutionContract';

import { resolveSupportedServiceContract } from './resolveSupportedServiceContract.js';

/** Resolve and prepare an ordinary command invocation. */
export const resolveServiceExecution = makeFn(
  'ServiceVersionRepo.resolveServiceExecution',
)(function* (
  command: Exclude<typeof ServiceChainedCommandSchema.Type, { payload: null }>,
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
  if (preparedReplayInput !== undefined) {
    if (preparedReplayInput._tag === 'Unsupported') {
      if (
        executionContract === undefined ||
        command.contractVersion <= executionContract.version
      ) {
        return yield* makeZerospinError(
          'service-replay-prepared-input-invalid',
        );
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
    if ('claims' in command !== (actorClaims !== undefined)) {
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
    return {
      sourceHasExtension: preparedReplayInput.sourceHasExtension,
      executionContract,
      actorClaims:
        command.kind === 'actor'
          ? (yield* receivingActorFacts({
              actor: executionRelease.actors[command.actorName],
              fromVersion: command.actorVersion,
              original: actorClaims,
              downFacts: preparedReplayInput.downFacts,
              contract: executionContract,
              payload,
            })).actorClaims
          : undefined,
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
  const system = yield* System;
  const serviceRegistry = system.services[command.serviceName]?.releases ?? {};
  const originatingRelease = serviceRegistry[command.serviceVersion];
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
    command.kind === 'system'
      ? findOriginalSystemContract(
          originatingRelease ??
            findExecutionPredecessor(executionRelease, command.serviceVersion),
          command,
        )
      : (continuationContract ??
        resolveSupportedServiceContract(serviceRegistry, command));
  if (sourceContract === undefined) {
    return yield* makeZerospinError('service-contract-version-unsupported');
  }
  const actor =
    command.kind === 'actor'
      ? yield* resolveServiceActorVersion(serviceRegistry, {
          actorName: command.actorName,
          actorVersion: command.actorVersion,
        })
      : undefined;
  const actorClaims =
    originalActorClaims ??
    (yield* decodeAndValidateActorClaims(command, actor));
  if (
    !isServiceContract(sourceContract) ||
    !isNonExternalContract(sourceContract)
  ) {
    return yield* makeZerospinError('external-contract-kind-mismatch');
  }
  // A receiving grant cannot prove what the addressed release admitted.
  const replay = command.serviceVersion !== executionRelease.version;
  if (
    replay &&
    command.kind === 'actor' &&
    (originatingRelease?.actors[command.actorName]?.version !==
      command.actorVersion ||
      actor?.contracts[command.commandName]?.version !==
        command.contractVersion)
  ) {
    return yield* makeZerospinError('service-contract-lineage-unsupported');
  }
  const decodedPayload = yield* decodeAndAdaptPayload(sourceContract, {
    command,
  });
  if (replay && actor && actorClaims) {
    yield* validateIdentityPayload({
      actor,
      contract: sourceContract,
      claims: actorClaims,
      payload: decodedPayload,
      requireBindings: false,
    });
  }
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
  return {
    executionContract,
    actorClaims:
      command.kind === 'actor' && replay
        ? (yield* receivingActorFacts({
            actor: executionRelease.actors[command.actorName],
            source: actor,
            fromVersion: command.actorVersion,
            original: actorClaims,
            contract: executionContract,
            payload: invocation.payload,
          })).actorClaims
        : actorClaims,
    invocation,
    sourceHasExtension:
      originatingRelease?.extensions[command.commandName] !== undefined,
  };
});
