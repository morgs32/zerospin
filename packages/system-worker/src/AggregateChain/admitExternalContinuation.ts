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
import { AggregateExternalContinuationSchema } from '../externalOperations/invocationStorage.js';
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
) {
  const filter = externalOperationAt(pendingExternalOperations, submission);
  if (!tx.select().from(pendingExternalOperations).where(filter).get()) return;
  const { parentCommandId, operationIndex, command, failure } = submission;
  const admitted = yield* appendAggregateCommand(
    tx,
    { ...command, externalOrigin: { parentCommandId, operationIndex } },
    failure,
  );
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
  const { db, key } = props;
  const submission = yield* Schema.decodeUnknownEffect(
    Schema.toType(AggregateExternalContinuationSchema),
  )(props.submission, { onExcessProperty: 'error' }).pipe(
    mapParseError({
      code: 'external-continuation-invalid',
      prefix: 'Invalid external continuation',
    }),
  );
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
  const grant = yield* props
    .admission(pending.aggregateVersion)
    .pipe(Effect.result);
  if (Result.isFailure(grant)) {
    // A competing submission may have committed before retirement refused this one.
    if (readPending() === undefined) return yield* readPriorAdmission;
    return yield* Effect.fail(grant.failure);
  }
  const spec = yield* getEmittingSystemSpec({
    aggregateName: key.aggregateName,
    aggregateVersion: pending.aggregateVersion,
  });
  const owner = spec.aggregates[key.aggregateName];
  const contract =
    owner?.contractVersions[pending.externalContractName]?.[
      pending.externalContractVersion
    ]?.external;
  if (
    owner?.releases[pending.aggregateVersion]?.external[
      pending.externalContractName
    ] !== pending.externalContractVersion ||
    contract === undefined ||
    owner.contractVersions[command.commandName]?.[command.contractVersion]
      ?.agentResource !== undefined ||
    owner.releases[pending.aggregateVersion]?.contracts[command.commandName] !==
      command.contractVersion ||
    contract[command.branch].commandName !== command.commandName ||
    contract[command.branch].version !== command.contractVersion
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  if ((command.payload === null) !== (submission.failure !== null)) {
    return yield* makeZerospinError(
      'aggregate-command-payload-failure-invalid',
    );
  }
  // Both branches may invoke the same contract. Only the pinned release knows
  // which branch and payload it froze after observing the provider outcome.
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
  const admitted = yield* admitExternalContinuationTx(db, submission).pipe(
    props.commitWithRecovery,
  );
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
  if (submission) {
    const local = db
      .select({ id: commands.id })
      .from(commands)
      .where(eq(commands.aggregateIndex, parentAggregateIndex))
      .get();
    const parent =
      local ??
      (yield* readPage({
        afterIndex: parentAggregateIndex - 1,
        maxIndex: parentAggregateIndex,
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
          parentAggregateIndex,
          db.select().from(commandProgress).get()?.compactedThroughIndex ?? 0,
          readPage,
        )
      : readAdmittedAggregateCommand(row, key);
  const {
    aggregateIndex,
    outcome: _outcome,
    payloadFailure,
    id: _id,
    ...retainedCommand
  } = retained;
  if (aggregateIndex <= parentAggregateIndex) {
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
        aggregateName: retainedCommand.aggregateName,
        aggregateVersion: retainedCommand.aggregateVersion,
        aggregateId: retainedCommand.aggregateId,
        ...position,
        aggregateIndex,
      },
    });
  }
  return { aggregateIndex, aggregateVersion: retainedCommand.aggregateVersion };
});
