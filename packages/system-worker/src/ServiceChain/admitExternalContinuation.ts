import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { findPublishedExternalCommand } from '../externalOperations/evaluateForegroundCommand.js';
import { externalOperationAt } from '../externalOperations/externalOperationAt.js';
import { ServiceExternalContinuationSchema } from '../externalOperations/invocationStorage.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import { readServiceCommandOccurrence } from './readServiceCommandOccurrence.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import type { IServiceCommandOccurrence } from './types.js';

export type IServiceExternalContinuation =
  typeof ServiceExternalContinuationSchema.Type;

const { pendingExternalOperations, commands, finalizedPosition } =
  serviceChainDbConfig.schema;

/** The pending assignment and its admitted child change ownership in one commit. */
const admitExternalContinuationTx = makeTx(
  'ServiceChain.admitExternalContinuationTx',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  submission: IServiceExternalContinuation,
) {
  const filter = externalOperationAt(pendingExternalOperations, submission);
  if (!tx.select().from(pendingExternalOperations).where(filter).get()) return;
  const { parentCommandId, operationIndex, command, failure } = submission;
  const admitted = yield* appendServiceCommand(
    tx,
    { ...command, externalOrigin: { parentCommandId, operationIndex } },
    failure,
  );
  tx.delete(pendingExternalOperations).where(filter).run();
  return { serviceIndex: admitted.serviceIndex };
});

export interface IServiceContinuationHistory<E, R> {
  db: IDb<typeof serviceChainDbConfig>;
  key: { systemId: string; serviceName: string };
  readPage: (page: {
    afterIndex: number;
    maxIndex: number;
  }) => Effect.Effect<
    { rows: readonly { row: IServiceCommandOccurrence; index: number }[] },
    E,
    R
  >;
}

export const admitExternalContinuation = Effect.fn(
  'ServiceChain.admitExternalContinuation',
)(function* <E, R>(
  props: IServiceContinuationHistory<E, R> & {
    submission: IServiceExternalContinuation;
    admission: (version: number) => Effect.Effect<unknown, E, R>;
    readSubmission: (
      version: number,
      position: IExternalOperationPosition,
    ) => Effect.Effect<IServiceExternalContinuation | null, E, R>;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  const { db, key } = props;
  const submission = yield* Schema.decodeUnknownEffect(
    Schema.toType(ServiceExternalContinuationSchema),
  )(props.submission, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'external-continuation-invalid',
      prefix: 'Invalid external continuation',
    }),
  );
  const { command, parentServiceIndex } = submission;
  const readPending = () =>
    db
      .select()
      .from(pendingExternalOperations)
      .where(externalOperationAt(pendingExternalOperations, submission))
      .get();
  const readPriorAdmission = readAdmittedExternalContinuation(
    props,
    {
      parentCommandId: submission.parentCommandId,
      operationIndex: submission.operationIndex,
    },
    parentServiceIndex,
    submission,
  ).pipe(Effect.map(({ serviceIndex }) => ({ serviceIndex })));
  const pending = readPending();
  if (pending === undefined) {
    return yield* readPriorAdmission;
  }
  if (
    command.serviceName !== key.serviceName ||
    pending.serviceVersion !== command.serviceVersion ||
    pending.parentServiceIndex !== parentServiceIndex
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  const grant = yield* props
    .admission(pending.serviceVersion)
    .pipe(Effect.result);
  if (Result.isFailure(grant)) {
    // A competing submission may have committed before retirement refused this grant.
    if (readPending() === undefined) {
      return yield* readPriorAdmission;
    }
    return yield* Effect.fail(grant.failure);
  }
  const spec = yield* getEmittingSystemSpec({
    serviceName: key.serviceName,
    serviceVersion: pending.serviceVersion,
  });
  const owner = spec.services[key.serviceName];
  const contract =
    owner?.contractVersions[pending.externalContractName]?.[
      pending.externalContractVersion
    ]?.external;
  if (
    owner?.releases[pending.serviceVersion]?.external[
      pending.externalContractName
    ] !== pending.externalContractVersion ||
    contract === undefined ||
    owner.contractVersions[command.commandName]?.[command.contractVersion]
      ?.agentResource !== undefined ||
    owner.releases[pending.serviceVersion]?.contracts[command.commandName] !==
      command.contractVersion ||
    contract[command.branch].commandName !== command.commandName ||
    contract[command.branch].version !== command.contractVersion
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  if ((command.payload === null) !== (submission.failure !== null)) {
    return yield* makeZerospinError('service-command-payload-failure-invalid');
  }
  // Both branches may invoke the same contract. Only the pinned release knows
  // which branch and payload it froze after observing the provider outcome.
  const frozen = yield* props.readSubmission(pending.serviceVersion, {
    parentCommandId: submission.parentCommandId,
    operationIndex: submission.operationIndex,
  });
  if (!isEqual(frozen, submission)) {
    if (readPending() === undefined) return yield* readPriorAdmission;
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  const admitted = yield* admitExternalContinuationTx(db, submission).pipe(
    props.commitWithRecovery,
  );
  return admitted ?? (yield* readPriorAdmission);
});

export const readAdmittedExternalContinuation = Effect.fn(
  'ServiceChain.readAdmittedExternalContinuation',
)(function* <E, R>(
  { db, key, readPage }: IServiceContinuationHistory<E, R>,
  position: IExternalOperationPosition,
  parentServiceIndex: number,
  submission?: IServiceExternalContinuation,
) {
  if (submission) {
    const local = db
      .select({ id: commands.id })
      .from(commands)
      .where(eq(commands.serviceIndex, parentServiceIndex))
      .get();
    const parent =
      local ??
      (yield* readPage({
        afterIndex: parentServiceIndex - 1,
        maxIndex: parentServiceIndex,
      })).rows[0]?.row;
    if (parent?.id !== position.parentCommandId) {
      return yield* makeZerospinError(
        'external-continuation-assignment-mismatch',
      );
    }
  }
  const row = db
    .select()
    .from(commands)
    .where(externalOperationAt(commands, position))
    .get();
  const retained =
    row === undefined
      ? yield* findPublishedExternalCommand(
          position,
          parentServiceIndex,
          db.select().from(finalizedPosition).get()?.compactedThroughIndex ?? 0,
          readPage,
        )
      : readServiceCommandOccurrence(row, key);
  const {
    serviceIndex,
    outcome: _outcome,
    payloadFailure,
    id: _id,
    ...retainedCommand
  } = retained;
  if (serviceIndex <= parentServiceIndex) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  if (
    submission &&
    (!isEqual(
      { ...submission.command, externalOrigin: position },
      retainedCommand,
    ) ||
      !isEqual(submission.failure, payloadFailure ?? null))
  ) {
    return yield* makeZerospinError({
      code: 'external-continuation-content-conflict',
      extra: {
        serviceName: retainedCommand.serviceName,
        serviceVersion: retainedCommand.serviceVersion,
        ...position,
        serviceIndex,
      },
    });
  }
  return { serviceIndex, serviceVersion: retainedCommand.serviceVersion };
});
