import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { and, eq, isNull } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { serviceVersionRepoNameUtils } from '../ServiceVersionRepo/serviceVersionRepoName.js';
import type { IChainWorkStep } from '../SystemRepo/releaseUse/makeChainReleaseWork.js';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';

const {
  commands,
  externalInvocationProgress,
  externalOperationOutbox,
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
        isNull(commands.outcome),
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
  const assignments = db
    .select({
      externalCommandId: externalOperationOutbox.externalCommandId,
      enqueueIndex: externalOperationOutbox.enqueueIndex,
      serviceIndex: externalOperationOutbox.parentServiceIndex,
      continuationAdmitted: externalOperationOutbox.continuationAdmitted,
    })
    .from(externalOperationOutbox)
    .where(eq(externalOperationOutbox.serviceVersion, serviceVersion))
    .orderBy(externalOperationOutbox.enqueueIndex)
    .all();
  for (const { continuationAdmitted, ...assignment } of assignments) {
    if (assignment.enqueueIndex > (progress?.acknowledgedEnqueueIndex ?? 0)) {
      work.push({
        ...assignment,
        step: 'assignment-awaiting-enqueue-acknowledgement',
      });
    } else if (!continuationAdmitted) {
      work.push({
        ...assignment,
        step: 'assignment-awaiting-continuation-admission',
      });
    }
  }

  // The frozen delivery remains authoritative after compaction of its parent.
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
      destinationOutcome,
    } = Schema.decodeUnknownSync(
      serviceChainDbConfig.tables.commandOperationOutbox.codec,
    )(row);
    const addressedRelease =
      command.type === 'service' &&
      command.command.serviceName === key.serviceName &&
      command.command.serviceVersion === serviceVersion;
    if (
      destinationOutcome === null &&
      (emittingVersion === serviceVersion || addressedRelease)
    ) {
      work.push({
        commandId: command.command.id,
        ...(command.type === 'aggregate' && {
          destinationAggregateId: command.command.aggregateId,
        }),
        serviceIndex,
        step: 'recorded-command-awaiting-destination-outcome',
      });
    }
    if (command.continuation?.ownerVersion === serviceVersion) {
      work.push({
        commandId: command.continuation.id,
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
