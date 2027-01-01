import type { IExternalOperationPosition } from '@zerospin/core/contracts/CommandSchema';
import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import { isEqual } from 'es-toolkit';

import { validateContinuationParent } from '../commandProvenance.js';
import { findPublishedExternalCommand } from '../externalOperations/evaluateForegroundCommand.js';
import { externalOperationAt } from '../externalOperations/externalOperationAt.js';
import type { ServiceExternalContinuationSchema } from '../externalOperations/invocationStorage.js';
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
  pending: typeof pendingExternalOperations.$inferSelect,
) {
  const filter = externalOperationAt(pendingExternalOperations, submission);
  const current = tx
    .select()
    .from(pendingExternalOperations)
    .where(filter)
    .get();
  if (current === undefined) return;
  const { parentServiceIndex, operationIndex, command } = submission;
  const parent = tx
    .select({
      id: commands.id,
      commandName: commands.commandName,
      version: commands.serviceVersion,
      disposition: commands.disposition,
      result: commands.result,
      finalizedAt: commands.finalizedAt,
    })
    .from(commands)
    .where(eq(commands.serviceIndex, parentServiceIndex))
    .get();
  // The grant and frozen submission were read outside the transaction.
  // Compaction can remove the parent, but only the exact pending assignment can issue its child.
  if (!isEqual(current, pending)) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  yield* validateContinuationParent({
    parent,
    parentCommandId: pending.parentCommandId,
    sourceIndex: parentServiceIndex,
    version: pending.serviceVersion,
    compactedThroughIndex:
      parent === undefined
        ? (tx.select().from(finalizedPosition).get()?.compactedThroughIndex ??
          0)
        : 0,
    code: 'external-continuation-assignment-mismatch',
  });
  const admitted = yield* appendServiceCommand(tx, {
    ...command,
    sourceIndex: parentServiceIndex,
    operationIndex,
  });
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
  const { db, key, submission } = props;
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
  const spec = yield* getEmittingSystemSpec({
    serviceName: key.serviceName,
    serviceVersion: pending.serviceVersion,
  });
  const owner = spec.services[key.serviceName];
  const continuation =
    owner?.contractVersions[command.commandName]?.[command.contractVersion]
      ?.continues;
  const contract =
    owner?.contractVersions[pending.externalContractName]?.[
      pending.externalContractVersion
    ]?.external;
  if (
    owner?.releases[pending.serviceVersion]?.external[
      pending.externalContractName
    ] !== pending.externalContractVersion ||
    continuation?.operationName !== 'external' ||
    continuation.contractName !== pending.externalContractName ||
    continuation.contractVersion !== pending.externalContractVersion ||
    owner.releases[pending.serviceVersion]?.contracts[command.commandName] !==
      command.contractVersion ||
    contract?.continuation?.commandName !== command.commandName ||
    contract.continuation.version !== command.contractVersion
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  // The emitting VersionRepo freezes the submission after the provider result.
  // A caller must match that exact input and parent before the Chain appends it.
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
  // Only the exact pending assignment and frozen submission authorize the
  // private drain. The append transaction rechecks the assignment after registration.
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
  const admitted = yield* admitExternalContinuationTx(
    db,
    submission,
    pending,
  ).pipe(props.commitWithRecovery);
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
  const local = db
    .select({ id: commands.id, serviceVersion: commands.serviceVersion })
    .from(commands)
    .where(eq(commands.serviceIndex, parentServiceIndex))
    .get();
  const parent =
    local ??
    (yield* readPage({
      afterIndex: parentServiceIndex - 1,
      maxIndex: parentServiceIndex,
    })).rows[0]?.row;
  if (
    parent?.id !== position.parentCommandId ||
    !('serviceVersion' in parent) ||
    parent.serviceVersion === null
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  if (
    submission &&
    (submission.parentServiceIndex !== parentServiceIndex ||
      submission.parentCommandId !== position.parentCommandId ||
      submission.operationIndex !== position.operationIndex)
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  const row = db
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.origin, 'continuation'),
        eq(commands.sourceIndex, parentServiceIndex),
        eq(commands.operationIndex, position.operationIndex),
      ),
    )
    .get();
  const retained =
    row === undefined
      ? yield* findPublishedExternalCommand(
          position.operationIndex,
          parentServiceIndex,
          db.select().from(finalizedPosition).get()?.compactedThroughIndex ?? 0,
          readPage,
        )
      : readServiceCommandOccurrence(row, key);
  if (retained.origin !== 'continuation') {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  const { serviceIndex, outcome: _outcome, id, ...retainedCommand } = retained;
  if (
    serviceIndex <= parentServiceIndex ||
    'declaration' in retainedCommand ||
    position.parentCommandId === id ||
    retainedCommand.serviceVersion !== parent.serviceVersion ||
    retainedCommand.sourceIndex !== parentServiceIndex ||
    retainedCommand.operationIndex !== position.operationIndex
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  if (
    submission &&
    !isEqual(
      {
        ...submission.command,
        sourceIndex: parentServiceIndex,
        operationIndex: position.operationIndex,
      },
      retainedCommand,
    )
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
  return { id, serviceIndex, serviceVersion: retainedCommand.serviceVersion };
});
