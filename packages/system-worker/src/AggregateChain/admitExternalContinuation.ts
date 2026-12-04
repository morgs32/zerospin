import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { findPublishedExternalCommand } from '../externalOperations/evaluateForegroundCommand.js';
import { AggregateExternalContinuationSchema } from '../externalOperations/invocationStorage.js';
import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';
import { appendAggregateCommand } from './appendAggregateCommand.js';
import { readAdmittedAggregateCommand } from './readAdmittedAggregateCommand.js';
import type { IAdmittedAggregateCommand } from './types.js';

export type IAggregateExternalContinuation =
  typeof AggregateExternalContinuationSchema.Type;

const { externalOperationOutbox, commands, commandProgress } =
  aggregateChainDbConfig.schema;

/** The pending assignment and its admitted child change ownership in one commit. */
const admitPendingContinuationTx = makeTx(
  'AggregateChain.admitPendingContinuation',
)(function* (
  tx: ITx<typeof aggregateChainDbConfig>,
  submission: IAggregateExternalContinuation,
) {
  const { command, failure } = submission;
  const position = eq(externalOperationOutbox.externalCommandId, command.id);
  const pending = tx
    .select()
    .from(externalOperationOutbox)
    .where(position)
    .get();
  if (pending === undefined || pending.continuationAdmitted) return;
  const admitted = yield* appendAggregateCommand(tx, command, failure);
  const progress = tx
    .select()
    .from(aggregateChainDbConfig.schema.externalInvocationProgress)
    .where(
      eq(
        aggregateChainDbConfig.schema.externalInvocationProgress
          .aggregateVersion,
        pending.aggregateVersion,
      ),
    )
    .get();
  if (progress === undefined) {
    return yield* makeZerospinError('external-invocation-progress-missing');
  }
  if (pending.enqueueIndex <= progress.acknowledgedEnqueueIndex) {
    tx.delete(externalOperationOutbox).where(position).run();
  } else {
    tx.update(externalOperationOutbox)
      .set({ continuationAdmitted: true })
      .where(position)
      .run();
  }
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
    producerLease: Effect.Effect<unknown, E, R>;
    wake: () => Effect.Effect<unknown, E, R>;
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
  const pendingAssignment = () =>
    db
      .select()
      .from(externalOperationOutbox)
      .where(
        and(
          eq(externalOperationOutbox.externalCommandId, command.id),
          eq(externalOperationOutbox.continuationAdmitted, false),
        ),
      )
      .get();
  const readPriorAdmission = readAdmittedExternalContinuation(
    props,
    command.id,
    parentAggregateIndex,
    submission,
  ).pipe(Effect.map(({ aggregateIndex }) => ({ aggregateIndex })));
  const pending = pendingAssignment();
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
  const grant = yield* props.producerLease.pipe(Effect.result);
  if (Result.isFailure(grant)) {
    // A competing submission may have committed before retirement refused this one.
    if (pendingAssignment() === undefined) return yield* readPriorAdmission;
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
    ![contract.onSuccess, contract.onFailure].some(
      branch =>
        branch.commandName === command.commandName &&
        branch.version === command.contractVersion,
    )
  ) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  const admitted = yield* admitPendingContinuationTx(db, submission).pipe(
    Effect.ensuring(props.wake().pipe(Effect.exit)),
  );
  return admitted ?? (yield* readPriorAdmission);
});

export const readAdmittedExternalContinuation = Effect.fn(
  'AggregateChain.readAdmittedExternalContinuation',
)(function* <E, R>(
  { db, key, readPage }: IAggregateContinuationHistory<E, R>,
  id: `cmd_${string}`,
  parentAggregateIndex: number,
  submission?: IAggregateExternalContinuation,
) {
  const row = db.select().from(commands).where(eq(commands.id, id)).get();
  const retained =
    row === undefined
      ? yield* findPublishedExternalCommand(
          id,
          parentAggregateIndex,
          db.select().from(commandProgress).get()?.compactedThroughIndex ?? 0,
          readPage,
        )
      : readAdmittedAggregateCommand(row, key);
  const {
    aggregateIndex,
    outcome: _outcome,
    payloadFailure,
    ...retainedCommand
  } = retained;
  if (aggregateIndex <= parentAggregateIndex) {
    return yield* makeZerospinError(
      'external-continuation-assignment-mismatch',
    );
  }
  if (
    submission &&
    (!isEqual(submission.command, retainedCommand) ||
      !isEqual(submission.failure, payloadFailure ?? null))
  ) {
    return yield* makeZerospinError({
      code: 'external-continuation-content-conflict',
      extra: {
        aggregateName: retainedCommand.aggregateName,
        aggregateVersion: retainedCommand.aggregateVersion,
        aggregateId: retainedCommand.aggregateId,
        externalCommandId: id,
        aggregateIndex,
      },
    });
  }
  return { aggregateIndex, aggregateVersion: retainedCommand.aggregateVersion };
});
