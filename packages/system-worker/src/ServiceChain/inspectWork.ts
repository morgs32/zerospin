import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { and, eq, isNull } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';

import { restoreSettlementRow } from '../commandOperations/settlementStorage.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { serviceVersionRepoNameUtils } from '../ServiceVersionRepo/serviceVersionRepoName.js';
import type { IChainWorkStep } from '../SystemRepo/releaseUse/makeChainReleaseWork.js';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';

const {
  commands,
  externalInvocationProgress,
  externalOperationOutbox,
  pendingExternalOperations,
  commandOperationOutbox,
} = serviceChainDbConfig.schema;

function readChainWork(
  db: IDb<typeof serviceChainDbConfig>,
  key: { serviceName: string },
  serviceVersion: number,
) {
  const work: IChainWorkStep[] = db
    .select({ commandId: commands.id, serviceIndex: commands.serviceIndex })
    .from(commands)
    .where(
      and(
        eq(commands.serviceVersion, serviceVersion),
        isNull(commands.disposition),
      ),
    )
    .orderBy(commands.serviceIndex)
    .all()
    .map(command => ({ ...command, step: 'command-awaiting-outcome' }));

  const progress = db
    .select({
      acknowledgedEnqueueIndex:
        externalInvocationProgress.acknowledgedEnqueueIndex,
    })
    .from(externalInvocationProgress)
    .where(eq(externalInvocationProgress.serviceVersion, serviceVersion))
    .get();
  const dispatch = db
    .select({
      parentCommandId: externalOperationOutbox.parentCommandId,
      operationIndex: externalOperationOutbox.operationIndex,
      enqueueIndex: externalOperationOutbox.enqueueIndex,
      serviceIndex: externalOperationOutbox.parentServiceIndex,
    })
    .from(externalOperationOutbox)
    .where(eq(externalOperationOutbox.serviceVersion, serviceVersion))
    .orderBy(externalOperationOutbox.enqueueIndex)
    .all();
  for (const row of dispatch) {
    work.push({ ...row, step: 'assignment-awaiting-enqueue-acknowledgement' });
  }
  const pending = db
    .select({
      parentCommandId: pendingExternalOperations.parentCommandId,
      operationIndex: pendingExternalOperations.operationIndex,
      enqueueIndex: pendingExternalOperations.enqueueIndex,
      serviceIndex: pendingExternalOperations.parentServiceIndex,
    })
    .from(pendingExternalOperations)
    .where(eq(pendingExternalOperations.serviceVersion, serviceVersion))
    .orderBy(pendingExternalOperations.enqueueIndex)
    .all();
  for (const row of pending) {
    if (row.enqueueIndex <= (progress?.acknowledgedEnqueueIndex ?? 0)) {
      work.push({ ...row, step: 'assignment-awaiting-continuation-admission' });
    }
  }

  const operations = db
    .select()
    .from(commandOperationOutbox)
    .orderBy(
      commandOperationOutbox.serviceIndex,
      commandOperationOutbox.operationIndex,
    )
    .all();
  for (const row of operations) {
    const {
      serviceVersion: emittingVersion,
      serviceIndex,
      command,
      operationIndex,
      destinationOutcome,
    } = Effect.runSync(
      serviceChainDbConfig.tables.commandOperationOutbox
        .decodeRow(row)
        .pipe(Effect.flatMap(restoreSettlementRow)),
    );
    const addressedRelease =
      command.type === 'service' &&
      command.command.serviceName === key.serviceName &&
      command.command.serviceVersion === serviceVersion;
    if (
      destinationOutcome === null &&
      (emittingVersion === serviceVersion || addressedRelease)
    ) {
      work.push({
        operationIndex,
        ...(command.type === 'aggregate' && {
          destinationAggregateId: command.command.aggregateId,
        }),
        serviceIndex,
        step: 'recorded-command-awaiting-destination-outcome',
      });
    }
    if (command.continuation?.ownerVersion === serviceVersion) {
      work.push({
        operationIndex,
        serviceIndex,
        step:
          destinationOutcome === null
            ? 'ordinary-continuation-awaiting-destination-outcome'
            : 'ordinary-continuation-awaiting-admission',
      });
    }
  }

  return { work, progress };
}

export const inspectWork = Effect.fn('ServiceChain.inspectWork')(function* (
  db: IDb<typeof serviceChainDbConfig>,
  key: { systemId: string; serviceName: string },
  serviceVersion: number,
) {
  const { work, progress } = readChainWork(db, key, serviceVersion);
  // The first assignment creates progress, which survives Chain compaction.
  if (!progress) return work;
  const releaseKey = { ...key, serviceVersion };
  const invocations = yield* getServiceVersionRepo({ key: releaseKey }).pipe(
    Effect.flatMap(repo =>
      Effect.promise(() => repo.inspectPendingInvocations()),
    ),
    Effect.flatMap(readRpcEnvelope),
    Effect.catchCause(cause =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.succeed(null),
    ),
  );
  if (invocations === null) {
    const executorRepoName =
      yield* serviceVersionRepoNameUtils.makeName(releaseKey);
    const current = readChainWork(db, key, serviceVersion).work;
    current.push({ step: 'executor-inspection-unavailable', executorRepoName });
    return current;
  }
  if (work.length || invocations.length) return [...work, ...invocations];
  // A continuation can finish its handoff while the release is being inspected.
  return readChainWork(db, key, serviceVersion).work;
});
