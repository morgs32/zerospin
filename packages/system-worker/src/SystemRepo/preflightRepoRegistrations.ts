import type { IDb, IDbConfig } from '@zerospin/core/drizzle/types';
import { systemWorkerStorageLayoutMismatch } from '@zerospin/core/system/ownerReleaseDeployment';
import { RepoTypeSchema } from '@zerospin/core/system/RepoTypeSchema';
import {
  mapParseError,
  type IAnyError,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { getTableName, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { actorCommandHistoryDbConfig } from '../actorCommandHistory/actorCommandHistoryDbConfig.js';
import { actorChainDbConfig } from '../actorVersionHistory/actorChainDbConfig.js';
import { actorVersionArchiveDbConfig } from '../actorVersionHistory/actorVersionArchive.js';
import { aggregateActorChainNameUtils } from '../AggregateActorChain/aggregateActorChainName.js';
import { getAggregateActorChain } from '../AggregateActorChain/getAggregateActorChain.js';
import { aggregateActorCommandArchiveNameUtils } from '../AggregateActorCommandArchive/aggregateActorCommandArchiveName.js';
import { getAggregateActorCommandArchive } from '../AggregateActorCommandArchive/getAggregateActorCommandArchive.js';
import { aggregateActorArchiveNameUtils } from '../AggregateActorVersionArchive/aggregateActorArchive.js';
import { aggregateActorVersionArchiveDbConfig } from '../AggregateActorVersionArchive/aggregateActorVersionArchiveDbConfig.js';
import { aggregateActorVersionArchiveNameUtils } from '../AggregateActorVersionArchive/aggregateActorVersionArchiveName.js';
import { getAggregateActorExposedArchive } from '../AggregateActorVersionArchive/getAggregateActorExposedArchive.js';
import { aggregateActorVersionChainNameUtils } from '../AggregateActorVersionChain/aggregateActorVersionChainName.js';
import { aggregateActorVersionRepoNameUtils } from '../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { aggregateAgentRepoDbConfig } from '../AggregateAgentRepo/aggregateAgentRepoDbConfig.js';
import { aggregateAgentRepoMigratableDORepoConfig } from '../AggregateAgentRepo/aggregateAgentRepoMigratableDORepoConfig.js';
import { aggregateChainDbConfig } from '../AggregateChain/aggregateChainDbConfig.js';
import { aggregateChainNameUtils } from '../AggregateChain/aggregateChainName.js';
import { getAggregateChain } from '../AggregateChain/getAggregateChain.js';
import { aggregateProjectionDbConfig } from '../aggregateProjection/aggregateProjectionDbConfig.js';
import { aggregateSessionChainDbConfig } from '../aggregateSessionChain/aggregateSessionChainDbConfig.js';
import { aggregateVersionArchiveDbConfig } from '../AggregateVersionArchive/aggregateVersionArchiveDbConfig.js';
import { aggregateVersionArchiveNameUtils } from '../AggregateVersionArchive/aggregateVersionArchiveName.js';
import { aggregateVersionChainDbConfig } from '../AggregateVersionChain/aggregateVersionChainDbConfig.js';
import { aggregateVersionChainNameUtils } from '../AggregateVersionChain/aggregateVersionChainName.js';
import { aggregateVersionRepoDbConfig } from '../AggregateVersionRepo/aggregateVersionRepoDbConfig.js';
import { aggregateVersionRepoNameUtils } from '../AggregateVersionRepo/aggregateVersionRepoName.js';
import { getAggregateVersionRepo } from '../AggregateVersionRepo/getAggregateVersionRepo.js';
import type { IRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import {
  getAggregateActorVersionArchive,
  getAggregateActorVersionChain,
  getAggregateActorVersionRepo,
  getAggregateVersionArchive,
  getAggregateVersionChain,
  getServiceActorVersionArchive,
  getServiceActorVersionChain,
  getServiceActorVersionRepo,
  getServiceVersionArchive,
  getServiceVersionChain,
} from '../ownerOperations/releaseRepoNamespaces.js';
import { getServiceActorChain } from '../ServiceActorChain/getServiceActorChain.js';
import { serviceActorChainNameUtils } from '../ServiceActorChain/serviceActorChainName.js';
import { getServiceActorCommandArchive } from '../ServiceActorCommandArchive/getServiceActorCommandArchive.js';
import { serviceActorCommandArchiveNameUtils } from '../ServiceActorCommandArchive/serviceActorCommandArchiveName.js';
import { getServiceActorExposedArchive } from '../ServiceActorVersionArchive/getServiceActorExposedArchive.js';
import { serviceActorArchiveNameUtils } from '../ServiceActorVersionArchive/serviceActorArchive.js';
import { serviceActorVersionArchiveDbConfig } from '../ServiceActorVersionArchive/serviceActorVersionArchiveDbConfig.js';
import { serviceActorVersionArchiveNameUtils } from '../ServiceActorVersionArchive/serviceActorVersionArchiveName.js';
import { serviceActorVersionChainDbConfig } from '../ServiceActorVersionChain/serviceActorVersionChainDbConfig.js';
import { serviceActorVersionChainNameUtils } from '../ServiceActorVersionChain/serviceActorVersionChainName.js';
import { serviceActorVersionRepoNameUtils } from '../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { serviceAgentRepoDbConfig } from '../ServiceAgentRepo/serviceAgentRepoDbConfig.js';
import { serviceAgentRepoMigratableDORepoConfig } from '../ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig.js';
import { getServiceChain } from '../ServiceChain/getServiceChain.js';
import { serviceChainDbConfig } from '../ServiceChain/serviceChainDbConfig.js';
import { serviceChainNameUtils } from '../ServiceChain/serviceChainName.js';
import { serviceProjectionDbConfig } from '../serviceProjection/serviceProjectionDbConfig.js';
import { serviceVersionArchiveDbConfig } from '../ServiceVersionArchive/serviceVersionArchiveDbConfig.js';
import { serviceVersionArchiveNameUtils } from '../ServiceVersionArchive/serviceVersionArchiveName.js';
import { serviceVersionChainDbConfig } from '../ServiceVersionChain/serviceVersionChainDbConfig.js';
import { serviceVersionChainNameUtils } from '../ServiceVersionChain/serviceVersionChainName.js';
import { getServiceVersionRepo } from '../ServiceVersionRepo/getServiceVersionRepo.js';
import { serviceVersionRepoDbConfig } from '../ServiceVersionRepo/serviceVersionRepoDbConfig.js';
import { serviceVersionRepoNameUtils } from '../ServiceVersionRepo/serviceVersionRepoName.js';

import { systemRepoDbConfig } from './systemRepoDbConfig.js';

interface IStorageReader {
  preflightStorage(): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
}

function layout<KEY extends { systemId: string }>(props: {
  names: IRepoNameUtils<KEY>;
  config: IDbConfig;
  includesModels?: boolean;
  getRepo?: (props: { key: KEY }) => Effect.Effect<IStorageReader, IAnyError>;
}) {
  const { names, config, includesModels, getRepo } = props;
  const fixed = Object.values(config.schema).map(getTableName);
  return {
    names,
    check: Effect.fn('SystemRepo.checkRegistration')(function* (input: {
      repoName: string;
      systemId: string;
      tableNames: readonly string[];
    }) {
      const { repoName, systemId, tableNames } = input;
      const key = yield* names.parseName(repoName);
      if (
        key.systemId !== systemId ||
        (yield* names.makeName(key)) !== repoName ||
        (!includesModels && tableNames.length !== fixed.length) ||
        !fixed.every(table => tableNames.includes(table))
      ) {
        return yield* systemWorkerStorageLayoutMismatch('SystemRepo', repoName);
      }
      // Resolve children only outside the catalog gate. A child can be waiting
      // for its own registration to finish on this same SystemRepo.
      return getRepo ? () => getRepo({ key }) : undefined;
    }),
  };
}

export const releaseRepoLayouts = {
  AggregateVersionRepo: layout({
    names: aggregateVersionRepoNameUtils,
    config: aggregateVersionRepoDbConfig,
    getRepo: getAggregateVersionRepo,
    includesModels: true,
  }),
  AggregateVersionChain: layout({
    names: aggregateVersionChainNameUtils,
    config: aggregateVersionChainDbConfig,
    getRepo: getAggregateVersionChain,
  }),
  AggregateVersionArchive: layout({
    names: aggregateVersionArchiveNameUtils,
    config: aggregateVersionArchiveDbConfig,
    getRepo: getAggregateVersionArchive,
  }),
  AggregateActorVersionRepo: layout({
    names: aggregateActorVersionRepoNameUtils,
    config: aggregateProjectionDbConfig,
    getRepo: getAggregateActorVersionRepo,
    includesModels: true,
  }),
  AggregateActorVersionChain: layout({
    names: aggregateActorVersionChainNameUtils,
    config: aggregateSessionChainDbConfig,
    getRepo: getAggregateActorVersionChain,
  }),
  AggregateActorVersionArchive: layout({
    names: aggregateActorVersionArchiveNameUtils,
    config: aggregateActorVersionArchiveDbConfig,
    getRepo: getAggregateActorVersionArchive,
  }),
  AggregateAgentRepo: layout({
    names: aggregateAgentRepoMigratableDORepoConfig.nameUtils,
    config: aggregateAgentRepoDbConfig,
  }),
  ServiceVersionRepo: layout({
    names: serviceVersionRepoNameUtils,
    config: serviceVersionRepoDbConfig,
    getRepo: getServiceVersionRepo,
    includesModels: true,
  }),
  ServiceVersionChain: layout({
    names: serviceVersionChainNameUtils,
    config: serviceVersionChainDbConfig,
    getRepo: getServiceVersionChain,
  }),
  ServiceVersionArchive: layout({
    names: serviceVersionArchiveNameUtils,
    config: serviceVersionArchiveDbConfig,
    getRepo: getServiceVersionArchive,
  }),
  ServiceActorVersionRepo: layout({
    names: serviceActorVersionRepoNameUtils,
    config: serviceProjectionDbConfig,
    getRepo: getServiceActorVersionRepo,
    includesModels: true,
  }),
  ServiceActorVersionChain: layout({
    names: serviceActorVersionChainNameUtils,
    config: serviceActorVersionChainDbConfig,
    getRepo: getServiceActorVersionChain,
  }),
  ServiceActorVersionArchive: layout({
    names: serviceActorVersionArchiveNameUtils,
    config: serviceActorVersionArchiveDbConfig,
    getRepo: getServiceActorVersionArchive,
  }),
  ServiceAgentRepo: layout({
    names: serviceAgentRepoMigratableDORepoConfig.nameUtils,
    config: serviceAgentRepoDbConfig,
  }),
};
const layouts = {
  ...releaseRepoLayouts,
  AggregateActorChain: layout({
    names: aggregateActorChainNameUtils,
    config: actorChainDbConfig,
    getRepo: getAggregateActorChain,
  }),
  AggregateActorCommandArchive: layout({
    names: aggregateActorCommandArchiveNameUtils,
    config: actorCommandHistoryDbConfig,
    getRepo: getAggregateActorCommandArchive,
  }),
  AggregateActorExposedArchive: layout({
    names: aggregateActorArchiveNameUtils,
    config: actorVersionArchiveDbConfig,
    getRepo: getAggregateActorExposedArchive,
  }),
  ServiceActorChain: layout({
    names: serviceActorChainNameUtils,
    config: actorChainDbConfig,
    getRepo: getServiceActorChain,
  }),
  ServiceActorCommandArchive: layout({
    names: serviceActorCommandArchiveNameUtils,
    config: actorCommandHistoryDbConfig,
    getRepo: getServiceActorCommandArchive,
  }),
  ServiceActorExposedArchive: layout({
    names: serviceActorArchiveNameUtils,
    config: actorVersionArchiveDbConfig,
    getRepo: getServiceActorExposedArchive,
  }),

  AggregateChain: layout({
    names: aggregateChainNameUtils,
    config: aggregateChainDbConfig,
    getRepo: getAggregateChain,
  }),
  ServiceChain: layout({
    names: serviceChainNameUtils,
    config: serviceChainDbConfig,
    getRepo: getServiceChain,
  }),
};

/** Validate the catalog synchronously and prepare read-only physical checks. */
export const preflightRepoRegistrations = Effect.fn(
  'SystemRepo.preflightRepoRegistrations',
)(function* (props: { db: IDb<typeof systemRepoDbConfig>; systemId: string }) {
  const { db, systemId } = props;
  if (
    !db.get(
      sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'repos'`,
    )
  ) {
    return [];
  }
  const registrations = [];
  const { repos } = systemRepoDbConfig.schema;
  for (const row of db
    .select()
    .from(repos)
    .orderBy(repos.repoType, repos.repoName)
    .all()) {
    const { repoType, repoName, tableNames } =
      yield* systemRepoDbConfig.tables.repos.decodeRow(row).pipe(
        mapParseError({
          code: 'system-worker-storage-layout-incompatible',
          prefix: 'Invalid Repo registration',
        }),
      );
    const incompatible = () =>
      systemWorkerStorageLayoutMismatch(
        'SystemRepo',
        `incompatible registration for ${repoType} ${repoName}`,
      );
    if (!Schema.is(RepoTypeSchema)(repoType) || repoType === 'SystemRepo') {
      return yield* incompatible();
    }
    const resolve = yield* layouts[repoType]
      .check({ repoName, systemId, tableNames })
      .pipe(Effect.mapError(incompatible));
    registrations.push({ repoType, repoName, tableNames, resolve });
  }
  return registrations;
});
