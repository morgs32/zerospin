import {
  DownFactsSchema,
  ScheduledReplayFactsSchema,
  receivingActorFacts,
  receivingScheduledActorFacts,
} from '@zerospin/core/actor/adaptActorFacts';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { decodeAndAdaptPayload } from '@zerospin/core/contracts/decodeAndAdaptPayload/decodeAndAdaptPayload';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { payloadHistory } from '@zerospin/core/contracts/payloadHistory';
import { resolveContractVersion } from '@zerospin/core/contracts/resolveContractVersion';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { IAdmittedAggregateCommand } from '../../AggregateChain/types.js';
import { validateContinuationGrant } from '../../commandOperations/validateContinuationGrant.js';

import { decodeAndValidateActorClaims } from './decodeAndValidateActorClaims.js';
import { findExecutionContract } from './findExecutionContract.js';

export const PreparedAggregateReplayPayloadSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Prepared'),
    adaptedPayload: Schema.String,
    downFacts: Schema.NullOr(DownFactsSchema),
    scheduledFacts: Schema.optionalKey(ScheduledReplayFactsSchema),
    actorClaims: Schema.NullOr(
      Schema.Struct({
        aggregateId: Schema.String,
        identity: Schema.Record(Schema.String, Schema.Unknown),
        claims: Schema.Record(Schema.String, Schema.Unknown),
      }),
    ),
    sourceHasExtension: Schema.Boolean,
  }),
  Schema.Struct({ _tag: Schema.Literal('Refused') }),
  Schema.Struct({ _tag: Schema.Literal('Denied') }),
]);
export type IPreparedAggregateReplayPayload =
  typeof PreparedAggregateReplayPayloadSchema.Type;

/** Resolve and prepare an ordinary command invocation. */
export const resolveAggregateExecution = makeFn(
  'AggregateVersionRepo.resolveAggregateExecution',
)(function* (
  command: Exclude<IAdmittedAggregateCommand, { origin: 'subscription' }>,
  executionAggregateRelease: IAnyAggregateRelease,
  preparedReplayPayload?: IPreparedAggregateReplayPayload,
  originalActorClaims?: Readonly<Record<string, unknown>>,
) {
  const executionContract = findExecutionContract(
    executionAggregateRelease,
    command,
  );
  const actor =
    'actorName' in command
      ? executionAggregateRelease.actors[command.actorName]
      : undefined;
  const originalAccess =
    command.actorAccess?._tag === 'Authorized'
      ? command.actorAccess.access
      : undefined;
  if (preparedReplayPayload !== undefined) {
    if (preparedReplayPayload._tag === 'Denied') {
      return yield* makeZerospinError(
        'aggregate-replay-prepared-payload-invalid',
      );
    }
    if (preparedReplayPayload._tag === 'Refused') {
      const reverseActor =
        'schedule' in command
          ? (executionAggregateRelease.actors[command.schedule.actorName]
              ?.version ?? Infinity) < command.schedule.actorVersion
          : 'actorName' in command &&
            actor !== undefined &&
            actor.version < command.actorVersion;
      if (
        executionContract === undefined ||
        (command.contractVersion <= executionContract.version && !reverseActor)
      ) {
        return yield* makeZerospinError(
          'aggregate-replay-prepared-payload-invalid',
        );
      }
      return yield* Effect.fail(DownAdapterRefused);
    }
    if (
      command.origin === 'continuation' &&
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
      (command.contractVersion <= executionContract.version &&
        preparedReplayPayload.adaptedPayload !== command.payload) ||
      (preparedReplayPayload.downFacts !== null &&
        (!('actorName' in command) ||
          actor === undefined ||
          command.actorVersion <= actor.version))
    ) {
      return yield* makeZerospinError(
        'aggregate-replay-prepared-payload-invalid',
      );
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
    const schedule = 'schedule' in command ? command.schedule : undefined;
    const scheduledActor =
      schedule && executionAggregateRelease.actors[schedule.actorName];
    const retained = preparedReplayPayload.scheduledFacts;
    if (
      (schedule !== undefined) !== (retained !== undefined) ||
      (schedule && (!scheduledActor || !originalAccess))
    ) {
      return yield* makeZerospinError(
        'aggregate-replay-prepared-payload-invalid',
      );
    }
    const scheduledFacts =
      schedule && scheduledActor && retained && originalAccess
        ? yield* receivingScheduledActorFacts(
            scheduledActor,
            schedule.actorVersion,
            retained.identity,
            originalAccess,
            retained.down,
          )
        : undefined;
    const receivingFacts =
      'actorName' in command
        ? yield* receivingActorFacts({
            actor,
            fromVersion: command.actorVersion,
            original: actorClaims,
            originalAccess,
            downFacts: preparedReplayPayload.downFacts,
            contract: executionContract,
            payload,
          })
        : {
            actorClaims: undefined,
            access: scheduledFacts?.access,
          };
    return {
      executionContract,
      ...receivingFacts,
      scheduledIdentity: scheduledFacts?.identity,
      invocation: {
        contract: executionContract,
        command,
        payload,
        aggregateId: command.aggregateId,
      },
    };
  }
  yield* validateContinuationGrant({
    release: executionAggregateRelease,
    command,
  });
  if (
    executionContract === undefined ||
    executionContract.version !== command.contractVersion
  ) {
    return yield* makeZerospinError('actor-contract-lineage-unsupported');
  }
  if ('actorName' in command && actor?.version !== command.actorVersion) {
    return yield* makeZerospinError('actor-version-unsupported');
  }
  const actorClaims =
    originalActorClaims ??
    (yield* decodeAndValidateActorClaims(command, actor));
  const payload = yield* decodeAndAdaptPayload(executionContract, { command });
  return {
    executionContract,
    actorClaims,
    access: originalAccess,
    scheduledIdentity: undefined,
    invocation: {
      contract: executionContract,
      command,
      payload,
      aggregateId: command.aggregateId,
    },
  };
});
