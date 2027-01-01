import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { resolveServiceActorVersion } from '@zerospin/core/serviceActor/getServiceActorVersion';
import { System } from '@zerospin/core/system/System';
import { getByKeyOrThrow } from '@zerospin/core/utils/getByKeyOrThrow';
import * as Effect from 'effect/Effect';

import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import { validateActorIdentity } from '../projection/actorProjection.js';
import { serviceProjectionDbConfig } from '../serviceProjection/serviceProjectionDbConfig.js';

import { serviceActorVersionRepoName } from './serviceActorVersionRepoName.js';

export const serviceActorVersionRepoMigratableDORepoConfig =
  makeMigratableDORepoConfig({
    migrations: [],
    ...serviceActorVersionRepoName,
    dbConfig: Effect.fn('ServiceActorVersionRepo.dbConfig')(function* ({
      key,
    }) {
      const system = yield* System;
      const serviceRelease = yield* getByKeyOrThrow({
        record: system.services[key.serviceName]?.releases ?? {},
        key: key.serviceVersion,
        recordKind: 'service versions',
      });
      const actor = yield* resolveServiceActorVersion(
        { [serviceRelease.version]: serviceRelease },
        key,
      );
      yield* validateActorIdentity({ actor, identity: key.identity });
      // Selection RAW SQL can read canonical tables without a complete declared dependency graph.
      return makeResourceDbConfig({
        models: { ...serviceRelease.models, ...actor.ownedModels },
        subscriptions: serviceRelease.subscriptions,
        otherTables: serviceProjectionDbConfig.tables,
      });
    }),
  });
