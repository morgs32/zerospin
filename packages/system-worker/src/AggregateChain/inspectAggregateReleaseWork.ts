import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { and, eq, isNull } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { aggregateVersionRepoNameUtils } from '../AggregateVersionRepo/aggregateVersionRepoName.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';
import type { IChainWorkStep } from '../SystemRepo/releaseUse/makeChainReleaseWork.js';

import { aggregateChainDbConfig } from './aggregateChainDbConfig.js';

const {
  commands,
  commandOperationOutbox,
  externalOperationOutbox,
  externalInvocationProgress,
} = aggregateChainDbConfig.schema;

function readChainWork(
  db: IDb<typeof aggregateChainDbConfig>,
  aggregateName: string,
  aggregateVersion: number,
) {
  const work: IChainWorkStep[] = db
    .select({ commandId: commands.id, aggregateIndex: commands.aggregateIndex })
    .from(commands)
    .where(
      and(
        eq(commands.aggregateVersion, aggregateVersion),
        isNull(commands.outcome),
      ),
    )
    .orderBy(commands.aggregateIndex)
    .all()
    .map(command => ({ ...command, step: 'command-awaiting-outcome' }));

  const progress = db
    .select({
      lastEnqueueIndex: externalInvocationProgress.lastEnqueueIndex,
      acknowledgedEnqueueIndex:
        externalInvocationProgress.acknowledgedEnqueueIndex,
    })
    .from(externalInvocationProgress)
    .where(eq(externalInvocationProgress.aggregateVersion, aggregateVersion))
    .get();
  const assignments = db
    .select({
      externalCommandId: externalOperationOutbox.externalCommandId,
      enqueueIndex: externalOperationOutbox.enqueueIndex,
      aggregateIndex: externalOperationOutbox.parentAggregateIndex,
      continuationAdmitted: externalOperationOutbox.continuationAdmitted,
    })
    .from(externalOperationOutbox)
    .where(eq(externalOperationOutbox.aggregateVersion, aggregateVersion))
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

  const operations = db
    .select()
    .from(commandOperationOutbox)
    .orderBy(
      commandOperationOutbox.aggregateIndex,
      commandOperationOutbox.operationIndex,
    )
    .all();
  for (const row of operations) {
    const {
      aggregateVersion: emittingVersion,
      aggregateIndex,
      command,
      destinationOutcome,
    } = Schema.decodeUnknownSync(
      aggregateChainDbConfig.tables.commandOperationOutbox.codec,
    )(row);
    const isDestinationRelease =
      command.type === 'aggregate' &&
      command.command.aggregateName === aggregateName &&
      command.command.aggregateVersion === aggregateVersion;
    if (
      destinationOutcome === null &&
      (emittingVersion === aggregateVersion || isDestinationRelease)
    ) {
      work.push({
        step: 'recorded-command-awaiting-destination-outcome',
        commandId: command.command.id,
        ...(command.type === 'aggregate' && {
          destinationAggregateId: command.command.aggregateId,
        }),
        aggregateIndex,
      });
    }
    if (command.continuation?.ownerVersion === aggregateVersion) {
      work.push({
        step:
          destinationOutcome === null
            ? 'ordinary-continuation-awaiting-destination-outcome'
            : 'ordinary-continuation-awaiting-admission',
        commandId: command.continuation.id,
        aggregateIndex,
      });
    }
  }
  return {
    work,
    hasExternalAssignments:
      (progress?.lastEnqueueIndex ?? 0) > 0 || assignments.length > 0,
  };
}

export const inspectAggregateReleaseWork = Effect.fn(
  'AggregateChain.inspectAggregateReleaseWork',
)(function* (
  db: IDb<typeof aggregateChainDbConfig>,
  key: { systemId: string; aggregateName: string; aggregateId: string },
  aggregateVersion: number,
) {
  const { work, hasExternalAssignments } = readChainWork(
    db,
    key.aggregateName,
    aggregateVersion,
  );
  // The enqueue cursor survives compaction. Without it or an assignment, this Chain has never sent work to the executor.
  if (!hasExternalAssignments) return work;
  const executorKey = { ...key, aggregateVersion };
  const invocations = yield* getAggregateVersionRepo({ key: executorKey }).pipe(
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
      yield* aggregateVersionRepoNameUtils.makeName(executorKey);
    return [
      ...readChainWork(db, key.aggregateName, aggregateVersion).work,
      { step: 'executor-inspection-unavailable', executorRepoName },
    ];
  }
  if (work.length || invocations.length) return [...work, ...invocations];
  // The executor may have handed off to an admitted child during its inspection.
  return readChainWork(db, key.aggregateName, aggregateVersion).work;
});
