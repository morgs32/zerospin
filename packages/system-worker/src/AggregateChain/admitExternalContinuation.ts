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
import type { AggregateExternalContinuationSchema } from '../externalOperations/invocationStorage.js';
import type { IRecoveryRegistry } from '../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { readAdmittedAggregateCommand } from './readAdmittedAggregateCommand.js';
import type { IAdmittedAggregateCommand } from './types.js';

export type IAggregateExternalContinuation =
  typeof AggregateExternalContinuationSchema.Type;

const { pendingExternalOperations, commands, commandProgress } =
  aggregateChainDbConfig.schema;

/** The pending assignment and its admitted child change ownership in one commit. */
const admitExternalContinuationTx = makeTx(
  'AggregateChain.admitExternalContinuationTx',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  submission: IAggregateExternalContinuation,
  pending: typeof pendingExternalOperations.$inferSelect,
) {
  const filter = externalOperationAt(pendingExternalOperations, submission);
  const current = tx
    .select()
    .from(pendingExternalOperations)
    .where(filter)
    .get();
  if (current === undefined) return;
  const { parentAggregateIndex, operationIndex, command } = submission;
  const parent = tx
    .select({
      id: commands.id,
      commandName: commands.commandName,
      version: commands.aggregateVersion,
      disposition: commands.disposition,
      result: commands.result,
      finalizedAt: commands.finalizedAt,
    })
    .from(commands)
    .where(eq(commands.aggregateIndex, parentAggregateIndex))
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
    sourceIndex: parentAggregateIndex,
    version: pending.aggregateVersion,
    compactedThroughIndex:
      parent === undefined
        ? (tx.select().from(commandProgress).get()?.compactedThroughIndex ?? 0)
        : 0,
    code: 'external-continuation-assignment-mismatch',
  });
  const admitted = yield* appendAggregateCommand(tx, {
    ...command,
    sourceIndex: parentAggregateIndex,
    operationIndex,
  });
  tx.delete(pendingExternalOperations).where(filter).run();
  return { aggregateIndex: admitted.aggregateIndex };
});

export interface IAggregateContinuationHistory<E, R> {
  db: IDb<typeof aggregateChainDbConfig>;
  key: { systemId: string; aggregateName: string; aggregateId: string };
  readPage: (page: {
    afterIndex: number;
    maxIndex: number;
  }) => Effect.Effect<
    { rows: readonly { row: IAdmittedAggregateCommand; index: number }[] },
    E,
    R
  >;
}

export const admitExternalContinuation = Effect.fn(
  'AggregateChain.admitExternalContinuation',
)(function* <E, R>(
  props: IAggregateContinuationHistory<E, R> & {
    submission: IAggregateExternalContinuation;
    admission: (version: number) => Effect.Effect<unknown, E, R>;
    readSubmission: (
      version: number,
      position: IExternalOperationPosition,
    ) => Effect.Effect<IAggregateExternalContinuation | null, E, R>;
    commitWithRecovery: IRecoveryRegistry['commitWithRecovery'];
  },
) {
  const { db, key, submission } = props;
  const { command, parentAggregateIndex } = submission;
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
    parentAggregateIndex,
    submission,
  ).pipe(Effect.map(({ aggregateIndex }) => ({ aggregateIndex })));
  const pending = readPending();
  if (pending === undefined) return yield* readPriorAdmission;
  if (
    command.aggregateName !== key.aggregateName ||
    command.aggregateId !== key.aggregateId ||
    pending.aggregateVersion !== command.aggregateVersion ||
    pending.parentAggregateIndex !== parentAggregateIndex
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  const spec = yield* getEmittingSystemSpec({
    aggregateName: key.aggregateName,
    aggregateVersion: pending.aggregateVersion,
  });
  const owner = spec.aggregates[key.aggregateName];
  const continuation =
    owner?.contractVersions[command.commandName]?.[command.contractVersion]
      ?.continues;
  const contract =
    owner?.contractVersions[pending.externalContractName]?.[
      pending.externalContractVersion
    ]?.external;
  if (
    owner?.releases[pending.aggregateVersion]?.external[
      pending.externalContractName
    ] !== pending.externalContractVersion ||
    continuation?.operationName !== 'external' ||
    continuation.contractName !== pending.externalContractName ||
    continuation.contractVersion !== pending.externalContractVersion ||
    owner.releases[pending.aggregateVersion]?.contracts[command.commandName] !==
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
  const frozen = yield* props.readSubmission(pending.aggregateVersion, {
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
    .admission(pending.aggregateVersion)
    .pipe(Effect.result);
  if (Result.isFailure(grant)) {
    // A competing submission may have committed before retirement refused this one.
    if (readPending() === undefined) return yield* readPriorAdmission;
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
  'AggregateChain.readAdmittedExternalContinuation',
)(function* <E, R>(
  { db, key, readPage }: IAggregateContinuationHistory<E, R>,
  position: IExternalOperationPosition,
  parentAggregateIndex: number,
  submission?: IAggregateExternalContinuation,
) {
  const local = db
    .select({ id: commands.id, aggregateVersion: commands.aggregateVersion })
    .from(commands)
    .where(eq(commands.aggregateIndex, parentAggregateIndex))
    .get();
  const parent =
    local ??
    (yield* readPage({
      afterIndex: parentAggregateIndex - 1,
      maxIndex: parentAggregateIndex,
    })).rows[0]?.row;
  if (
    parent?.id !== position.parentCommandId ||
    !('aggregateVersion' in parent) ||
    parent.aggregateVersion === null
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  if (
    submission &&
    (submission.parentAggregateIndex !== parentAggregateIndex ||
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
        eq(commands.sourceIndex, parentAggregateIndex),
        eq(commands.operationIndex, position.operationIndex),
      ),
    )
    .get();
  const retained =
    row === undefined
      ? yield* findPublishedExternalCommand(
          position.operationIndex,
          parentAggregateIndex,
          db.select().from(commandProgress).get()?.compactedThroughIndex ?? 0,
          readPage,
        )
      : readAdmittedAggregateCommand(row, key);
  if (retained.origin !== 'continuation') {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  const {
    aggregateIndex,
    outcome: _outcome,
    id,
    ...retainedCommand
  } = retained;
  if (
    aggregateIndex <= parentAggregateIndex ||
    'declaration' in retainedCommand ||
    position.parentCommandId === id ||
    retainedCommand.aggregateVersion !== parent.aggregateVersion ||
    retainedCommand.sourceIndex !== parentAggregateIndex ||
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
        sourceIndex: parentAggregateIndex,
        operationIndex: position.operationIndex,
      },
      retainedCommand,
    )
  ) {
    return yield* makeZerospinError({
      code: 'external-continuation-content-conflict',
      extra: {
        aggregateName: retainedCommand.aggregateName,
        aggregateVersion: retainedCommand.aggregateVersion,
        aggregateId: retainedCommand.aggregateId,
        ...position,
        aggregateIndex,
      },
    });
  }
  return {
    id,
    aggregateIndex,
    aggregateVersion: retainedCommand.aggregateVersion,
  };
});
