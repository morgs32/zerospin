import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { inArray } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { aggregateActorVersionRepoNameUtils } from '../../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { aggregateVersionRepoNameUtils } from '../../AggregateVersionRepo/aggregateVersionRepoName.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import {
  getAggregateActorVersionRepo,
  getServiceActorVersionRepo,
} from '../../ownerOperations/releaseRepoNamespaces.js';
import { serviceActorVersionRepoNameUtils } from '../../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { serviceVersionRepoNameUtils } from '../../ServiceVersionRepo/serviceVersionRepoName.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

/** Rearm the designated release's pending work after activation. */
export const wakeScheduledReleases = Effect.fn(
  'SystemRepo.wakeScheduledReleases',
)(function* (db: IDb<typeof systemRepoDbConfig>, system: ISystemSpec) {
  if (
    !Object.values(system.aggregates).some(
      owner => owner.scheduleDispatcher !== undefined,
    ) &&
    !Object.values(system.services).some(
      owner => owner.scheduleDispatcher !== undefined,
    )
  )
    return;

  const { repos } = systemRepoDbConfig.schema;
  const registered = db
    .select({ repoName: repos.repoName, repoType: repos.repoType })
    .from(repos)
    .where(
      inArray(repos.repoType, [
        'AggregateVersionRepo',
        'ServiceVersionRepo',
        'AggregateActorVersionRepo',
        'ServiceActorVersionRepo',
      ]),
    )
    .all();

  yield* Effect.forEach(
    registered,
    row =>
      Effect.gen(function* () {
        switch (row.repoType) {
          case 'AggregateVersionRepo': {
            const key = yield* aggregateVersionRepoNameUtils.parseName(
              row.repoName,
            );
            const { aggregateName, aggregateVersion } = key;
            const owner = system.aggregates[aggregateName];
            if (
              owner?.scheduleDispatcher !== aggregateVersion ||
              !Object.keys(
                owner.releases[aggregateVersion]?.scheduledContracts ?? {},
              ).length
            )
              return;
            const repo = yield* getAggregateVersionRepo({ key });
            yield* Effect.promise(() => repo.reconcileScheduleWake()).pipe(
              Effect.flatMap(readRpcEnvelope),
            );
            return;
          }
          case 'ServiceVersionRepo': {
            const key = yield* serviceVersionRepoNameUtils.parseName(
              row.repoName,
            );
            const { serviceName, serviceVersion } = key;
            const owner = system.services[serviceName];
            if (
              owner?.scheduleDispatcher !== serviceVersion ||
              !Object.keys(
                owner.releases[serviceVersion]?.scheduledContracts ?? {},
              ).length
            )
              return;
            const repo = yield* getServiceVersionRepo({ key });
            yield* Effect.promise(() => repo.reconcileScheduleWake()).pipe(
              Effect.flatMap(readRpcEnvelope),
            );
            return;
          }
          case 'AggregateActorVersionRepo': {
            const key = yield* aggregateActorVersionRepoNameUtils.parseName(
              row.repoName,
            );
            const { aggregateName, aggregateVersion, actorName, actorVersion } =
              key;
            const owner = system.aggregates[aggregateName];
            if (
              owner?.scheduleDispatcher !== aggregateVersion ||
              owner.releases[aggregateVersion]?.actors[actorName] !==
                actorVersion ||
              !Object.keys(
                owner.actorVersions[actorName]?.[actorVersion]
                  ?.scheduledContracts ?? {},
              ).length
            )
              return;
            const repo = yield* getAggregateActorVersionRepo({ key });
            yield* Effect.promise(() => repo.wakeActorSchedules()).pipe(
              Effect.flatMap(readRpcEnvelope),
            );
            return;
          }
          case 'ServiceActorVersionRepo': {
            const key = yield* serviceActorVersionRepoNameUtils.parseName(
              row.repoName,
            );
            const { serviceName, serviceVersion, actorName, actorVersion } =
              key;
            const owner = system.services[serviceName];
            if (
              owner?.scheduleDispatcher !== serviceVersion ||
              owner.releases[serviceVersion]?.actors[actorName] !==
                actorVersion ||
              !Object.keys(
                owner.actorVersions[actorName]?.[actorVersion]
                  ?.scheduledContracts ?? {},
              ).length
            )
              return;
            const repo = yield* getServiceActorVersionRepo({ key });
            yield* Effect.promise(() => repo.wakeActorSchedules()).pipe(
              Effect.flatMap(readRpcEnvelope),
            );
          }
        }
      }),
    { concurrency: 8, discard: true },
  );
});
