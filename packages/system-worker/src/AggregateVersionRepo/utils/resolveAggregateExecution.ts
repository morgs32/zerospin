import {
  DownFactsSchema,
  receivingActorFacts,
} from '@zerospin/core/actor/adaptActorFacts';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { resolveAggregateActorVersion } from '@zerospin/core/aggregateActor/getAggregateActorVersion';
import type { AggregateChainedCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import {
  isAggregateContract,
  isNonExternalContract,
} from '@zerospin/core/contracts/make/constructContractRelease';
import { payloadHistory } from '@zerospin/core/contracts/payloadHistory';
import { prepareAggregateInvocation } from '@zerospin/core/contracts/prepare/prepareAggregateInvocation';
import { resolveContractVersion } from '@zerospin/core/contracts/resolveContractVersion';
import { findExecutionPredecessor } from '@zerospin/core/declaration/executionContracts';
import { validateIdentityPayload } from '@zerospin/core/identity/validateIdentityPayload';
import { System } from '@zerospin/core/system/System';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { validateContinuationGrant } from '../../commandOperations/validateContinuationGrant.js';
import { findOriginalSystemContract } from '../../ownerOperations/findOriginalSystemContract.js';

import { decodeAndValidateActorClaims } from './decodeAndValidateActorClaims.js';
import { findExecutionContract } from './findExecutionContract.js';
import { resolveSupportedAggregateContract } from './resolveSupportedAggregateContract.js';

export const PreparedAggregateReplayPayloadSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Prepared'),
    sourcePayload: Schema.Record(Schema.String, Schema.Unknown),
    adaptedPayload: Schema.String,
    downFacts: Schema.NullOr(DownFactsSchema),
    actorClaims: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
    sourceHasExtension: Schema.Boolean,
  }),
  Schema.Struct({ _tag: Schema.Literal('Refused') }),
]);
export type IPreparedAggregateReplayPayload =
  typeof PreparedAggregateReplayPayloadSchema.Type;

/** Resolve and prepare an ordinary command invocation. */
export const resolveAggregateExecution = makeFn(
  'AggregateVersionRepo.resolveAggregateExecution',
)(function* (
  command: Exclude<
    typeof AggregateChainedCommandSchema.Type,
    { payload: null }
  >,
  executionAggregateRelease: IAnyAggregateRelease,
  preparedReplayPayload?: IPreparedAggregateReplayPayload,
  originalActorClaims?: Readonly<Record<string, unknown>>,
) {
  const executionContract = findExecutionContract(
    executionAggregateRelease,
    command,
  );
  const actorName = command.kind === 'actor' ? command.actorName : undefined;
  if (preparedReplayPayload !== undefined) {
    if (preparedReplayPayload._tag === 'Refused') {
      if (
        executionContract === undefined ||
        command.contractVersion <= executionContract.version
      ) {
        return yield* makeZerospinError(
          'aggregate-replay-prepared-payload-invalid',
        );
      }
      return yield* Effect.fail(DownAdapterRefused);
    }
    if (
      command.kind === 'continuation' &&
      preparedReplayPayload.adaptedPayload !== command.payload
    ) {
      return yield* makeZerospinError('command-continuation-unregistered');
    }
    const actorClaims = preparedReplayPayload.actorClaims ?? undefined;
    if (
      ('claims' in command &&
        actorClaims?.aggregateId !== command.aggregateId) ||
      (!('claims' in command) && actorClaims !== undefined)
    ) {
      return yield* makeZerospinError(
        'aggregate-replay-prepared-payload-invalid',
      );
    }
    if (executionContract === undefined) {
      return yield* makeZerospinError('aggregate-contract-unsupported');
    }
    if (
      command.contractVersion < executionContract.version &&
      resolveContractVersion(executionContract, command.contractVersion) ===
        undefined
    ) {
      return yield* makeZerospinError('aggregate-contract-unsupported');
    }
    const payload = yield* decodeAndAdaptPayload(executionContract, {
      history: payloadHistory(command, actorClaims),
      command: {
        commandName: command.commandName,
        contractVersion: Math.min(
          command.contractVersion,
          executionContract.version,
        ),
        payload: preparedReplayPayload.adaptedPayload,
      },
    });
    return {
      executionContract,
      actorName,
      actorClaims:
        command.kind === 'actor'
          ? (yield* receivingActorFacts({
              actor: executionAggregateRelease.actors[command.actorName],
              fromVersion: command.actorVersion,
              original: actorClaims,
              downFacts: preparedReplayPayload.downFacts,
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
              : preparedReplayPayload.sourcePayload,
        },
        payload,
        aggregateId: command.aggregateId,
      },
    };
  }
  const system = yield* System;
  const aggregateRegistry =
    system.aggregates[command.aggregateName]?.releases ?? {};
  const originatingRelease = aggregateRegistry[command.aggregateVersion];
  const continuationContract = yield* validateContinuationGrant({
    release:
      originatingRelease ??
      (command.kind === 'continuation'
        ? findExecutionPredecessor(
            executionAggregateRelease,
            command.aggregateVersion,
          )
        : undefined),
    command,
  });
  const sourceContract =
    command.kind === 'system'
      ? findOriginalSystemContract(
          originatingRelease ??
            findExecutionPredecessor(
              executionAggregateRelease,
              command.aggregateVersion,
            ),
          command,
        )
      : (continuationContract ??
        resolveSupportedAggregateContract(aggregateRegistry, command));
  if (sourceContract === undefined) {
    return yield* makeZerospinError('actor-contract-lineage-unsupported');
  }
  const actor =
    command.kind === 'actor'
      ? yield* resolveAggregateActorVersion(aggregateRegistry, {
          actorName: command.actorName,
          actorVersion: command.actorVersion,
        })
      : undefined;
  const actorClaims =
    originalActorClaims ??
    (yield* decodeAndValidateActorClaims(command, actor));
  if (
    !isAggregateContract(sourceContract) ||
    !isNonExternalContract(sourceContract)
  ) {
    return yield* makeZerospinError('external-contract-kind-mismatch');
  }
  // A receiving grant cannot prove what the addressed release admitted.
  const replay = command.aggregateVersion !== executionAggregateRelease.version;
  if (
    replay &&
    command.kind === 'actor' &&
    (originatingRelease?.actors[command.actorName]?.version !==
      command.actorVersion ||
      actor?.contracts[command.commandName]?.version !==
        command.contractVersion)
  ) {
    return yield* makeZerospinError('actor-contract-lineage-unsupported');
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
      requireBindings: command.kind === 'actor' && command.origin === 'session',
    });
  }
  if (
    !executionContract ||
    !resolveContractVersion(executionContract, command.contractVersion)
  ) {
    return yield* makeZerospinError('aggregate-contract-unsupported');
  }
  const invocation = yield* prepareAggregateInvocation({
    contract: executionContract,
    command: { ...command, payload: decodedPayload },
    history: replay ? payloadHistory(command, actorClaims) : undefined,
  });
  const adapted =
    command.kind === 'actor' && replay
      ? (yield* receivingActorFacts({
          actor: executionAggregateRelease.actors[command.actorName],
          source: actor,
          fromVersion: command.actorVersion,
          original: actorClaims,
          contract: executionContract,
          payload: invocation.payload,
        })).actorClaims
      : actorClaims;
  return { executionContract, actorName, actorClaims: adapted, invocation };
});
