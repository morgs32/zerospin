import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { inArray } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { aggregateActorVersionRepoNameUtils } from '../../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import {
  getAggregateActorVersionRepo,
  getServiceActorVersionRepo,
} from '../../ownerOperations/releaseRepoNamespaces.js';
import { serviceActorVersionRepoNameUtils } from '../../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

/** Wake existing Actors in the designated releases after owner activation. */
export const wakeScheduledActors = Effect.fn('SystemRepo.wakeScheduledActors')(
  function* (db: IDb<typeof systemRepoDbConfig>, system: ISystemSpec) {
    if (
      !Object.values(system.aggregates).some(
        owner => owner.scheduleDispatchers,
      ) &&
      !Object.values(system.services).some(owner => owner.scheduleDispatchers)
    )
      return;

    const { repos } = systemRepoDbConfig.schema;
    const actors = db
      .select({ repoName: repos.repoName, repoType: repos.repoType })
      .from(repos)
      .where(
        inArray(repos.repoType, [
          'AggregateActorVersionRepo',
          'ServiceActorVersionRepo',
        ]),
      )
      .all();

    yield* Effect.forEach(
      actors,
      row =>
        Effect.gen(function* () {
          if (row.repoType === 'AggregateActorVersionRepo') {
            const key = yield* aggregateActorVersionRepoNameUtils.parseName(
              row.repoName,
            );
            if (
              system.aggregates[key.aggregateName]?.scheduleDispatchers?.[
                key.actorName
              ] !== key.aggregateVersion
            )
              return;
            const repo = yield* getAggregateActorVersionRepo({ key });
            yield* Effect.promise(() => repo.wakeActorSchedules()).pipe(
              Effect.flatMap(readRpcEnvelope),
            );
            return;
          }
          const key = yield* serviceActorVersionRepoNameUtils.parseName(
            row.repoName,
          );
          if (
            system.services[key.serviceName]?.scheduleDispatchers?.[
              key.actorName
            ] !== key.serviceVersion
          )
            return;
          const repo = yield* getServiceActorVersionRepo({ key });
          yield* Effect.promise(() => repo.wakeActorSchedules()).pipe(
            Effect.flatMap(readRpcEnvelope),
          );
        }),
      { concurrency: 8, discard: true },
    );
  },
);
