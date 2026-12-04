import { makeTx } from '@zerospin/core/drizzle/make/makeTx';
import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { findPublishedExternalCommand } from '../externalOperations/evaluateForegroundCommand.js';
import { ServiceExternalContinuationSchema } from '../externalOperations/invocationStorage.js';
import { getEmittingSystemSpec } from '../ownerOperations/getEmittingSystemSpec.js';

import { appendServiceCommand } from './appendServiceCommand.js';
import { readServiceCommandOccurrence } from './readServiceCommandOccurrence.js';
import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import type { IServiceCommandOccurrence } from './types.js';

export type IServiceExternalContinuation =
  typeof ServiceExternalContinuationSchema.Type;

const { externalOperationOutbox, commands, finalizedPosition } =
  serviceChainDbConfig.schema;

/** The pending assignment and its admitted child change ownership in one commit. */
const admitPendingContinuationTx = makeTx(
  'ServiceChain.admitPendingContinuation',
)(function* (
  tx: ITx<typeof serviceChainDbConfig>,
  submission: IServiceExternalContinuation,
) {
  const { command, failure } = submission;
  const position = eq(externalOperationOutbox.externalCommandId, command.id);
  const pending = tx
    .select()
    .from(externalOperationOutbox)
    .where(position)
    .get();
  if (pending === undefined || pending.continuationAdmitted) return;
  const admitted = yield* appendServiceCommand(tx, command, failure);
  const progress = tx
    .select()
    .from(serviceChainDbConfig.schema.externalInvocationProgress)
    .where(
      eq(
        serviceChainDbConfig.schema.externalInvocationProgress.serviceVersion,
        pending.serviceVersion,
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
    admission: (
      version: number,
      commandId: string,
    ) => Effect.Effect<unknown, E, R>;
    producerLease: Effect.Effect<unknown, E, R>;
    wake: () => Effect.Effect<unknown, E, R>;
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
  const readAssignment = () =>
    db
      .select()
      .from(externalOperationOutbox)
      .where(eq(externalOperationOutbox.externalCommandId, command.id))
      .get();
  const readPriorAdmission = readAdmittedExternalContinuation(
    props,
    command.id,
    parentServiceIndex,
    submission,
  ).pipe(Effect.map(({ serviceIndex }) => ({ serviceIndex })));
  const pending = readAssignment();
  if (pending === undefined || pending.continuationAdmitted) {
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
    .admission(pending.serviceVersion, command.id)
    .pipe(Effect.result);
  if (Result.isFailure(grant)) {
    // A competing submission may have committed before retirement refused this grant.
    if (readAssignment()?.continuationAdmitted !== false) {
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
  yield* props.producerLease;
  const admitted = yield* admitPendingContinuationTx(db, submission).pipe(
    Effect.ensuring(props.wake().pipe(Effect.exit)),
  );
  return admitted ?? (yield* readPriorAdmission);
});

export const readAdmittedExternalContinuation = Effect.fn(
  'ServiceChain.readAdmittedExternalContinuation',
)(function* <E, R>(
  { db, key, readPage }: IServiceContinuationHistory<E, R>,
  id: `cmd_${string}`,
  parentServiceIndex: number,
  submission?: IServiceExternalContinuation,
) {
  const row = db.select().from(commands).where(eq(commands.id, id)).get();
  const retained =
    row === undefined
      ? yield* findPublishedExternalCommand(
          id,
          parentServiceIndex,
          db.select().from(finalizedPosition).get()?.compactedThroughIndex ?? 0,
          readPage,
        )
      : readServiceCommandOccurrence(row, key);
  const {
    serviceIndex,
    outcome: _outcome,
    payloadFailure,
    ...retainedCommand
  } = retained;
  if (serviceIndex <= parentServiceIndex) {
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
        serviceName: retainedCommand.serviceName,
        serviceVersion: retainedCommand.serviceVersion,
        externalCommandId: id,
        serviceIndex,
      },
    });
  }
  return { serviceIndex, serviceVersion: retainedCommand.serviceVersion };
});
