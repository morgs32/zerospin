import type { IDb } from '@zerospin/core/drizzle/types';
import { RepoTypeSchema } from '@zerospin/core/system/RepoTypeSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Record from 'effect/Record';
import * as Schema from 'effect/Schema';

import { aggregateActorVersionArchiveNameUtils } from '../../AggregateActorVersionArchive/aggregateActorVersionArchiveName.js';
import { aggregateActorVersionChainNameUtils } from '../../AggregateActorVersionChain/aggregateActorVersionChainName.js';
import { aggregateActorVersionRepoNameUtils } from '../../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { aggregateAgentNodeRepoMigratableDORepoConfig } from '../../AggregateAgentNodeRepo/aggregateAgentNodeRepoMigratableDORepoConfig.js';
import { aggregateAgentVersionChainNameUtils } from '../../AggregateAgentVersionChain/aggregateAgentVersionChainName.js';
import { aggregateAgentVersionRepoNameUtils } from '../../AggregateAgentVersionRepo/aggregateAgentVersionRepoName.js';
import { aggregateVersionArchiveNameUtils } from '../../AggregateVersionArchive/aggregateVersionArchiveName.js';
import { aggregateVersionChainNameUtils } from '../../AggregateVersionChain/aggregateVersionChainName.js';
import { aggregateVersionRepoNameUtils } from '../../AggregateVersionRepo/aggregateVersionRepoName.js';
import { serviceActorVersionArchiveNameUtils } from '../../ServiceActorVersionArchive/serviceActorVersionArchiveName.js';
import { serviceActorVersionChainNameUtils } from '../../ServiceActorVersionChain/serviceActorVersionChainName.js';
import { serviceActorVersionRepoNameUtils } from '../../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { serviceAgentNodeRepoMigratableDORepoConfig } from '../../ServiceAgentNodeRepo/serviceAgentNodeRepoMigratableDORepoConfig.js';
import { serviceAgentVersionChainNameUtils } from '../../ServiceAgentVersionChain/serviceAgentVersionChainName.js';
import { serviceAgentVersionRepoNameUtils } from '../../ServiceAgentVersionRepo/serviceAgentVersionRepoName.js';
import { serviceVersionArchiveNameUtils } from '../../ServiceVersionArchive/serviceVersionArchiveName.js';
import { serviceVersionChainNameUtils } from '../../ServiceVersionChain/serviceVersionChainName.js';
import { serviceVersionRepoNameUtils } from '../../ServiceVersionRepo/serviceVersionRepoName.js';
import { isAgentWakePaused } from '../hostedAgentWakeGate.js';
import {
  hasHostedPin,
  findHostedOwnerSpec,
  HostedReleaseRequestSchema,
  readHostedPins,
  readLastAgentPin,
} from '../hostedCatalog.js';
import { registerRepo } from '../registerRepo/registerRepo.js';
import { readCurrentSystemSpecHash } from '../requireAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

const repoNames = {
  AggregateVersionRepo: aggregateVersionRepoNameUtils,
  AggregateVersionChain: aggregateVersionChainNameUtils,
  AggregateVersionArchive: aggregateVersionArchiveNameUtils,
  AggregateActorVersionRepo: aggregateActorVersionRepoNameUtils,
  AggregateActorVersionChain: aggregateActorVersionChainNameUtils,
  AggregateActorVersionArchive: aggregateActorVersionArchiveNameUtils,
  AggregateAgentNodeRepo:
    aggregateAgentNodeRepoMigratableDORepoConfig.nameUtils,
  AggregateAgentVersionRepo: aggregateAgentVersionRepoNameUtils,
  AggregateAgentVersionChain: aggregateAgentVersionChainNameUtils,
  ServiceVersionRepo: serviceVersionRepoNameUtils,
  ServiceVersionChain: serviceVersionChainNameUtils,
  ServiceVersionArchive: serviceVersionArchiveNameUtils,
  ServiceActorVersionRepo: serviceActorVersionRepoNameUtils,
  ServiceActorVersionChain: serviceActorVersionChainNameUtils,
  ServiceActorVersionArchive: serviceActorVersionArchiveNameUtils,
  ServiceAgentNodeRepo: serviceAgentNodeRepoMigratableDORepoConfig.nameUtils,
  ServiceAgentVersionRepo: serviceAgentVersionRepoNameUtils,
  ServiceAgentVersionChain: serviceAgentVersionChainNameUtils,
};

export const registerHostedRepo = Effect.fn('SystemRepo.registerHostedRepo')(
  function* (
    db: IDb<typeof systemRepoDbConfig>,
    kv: DurableObjectStorage['kv'],
    systemId: string,
    input: { scope: unknown; registration: unknown; versionId: unknown },
  ) {
    const { scope, registration, versionId } =
      yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          ...HostedReleaseRequestSchema.fields,
          registration: Schema.Struct({
            repoType: RepoTypeSchema.pick(Record.keys(repoNames)),
            repoName: Schema.NonEmptyString,
            tableNames: Schema.Array(Schema.String),
          }),
        }),
      )(input, { onExcessProperty: 'error' }).pipe(
        mapParseError({
          code: 'system-spec-invalid',
          prefix: 'Invalid hosted Repo registration',
        }),
      );
    const { release } = scope;
    const { repoType, repoName } = registration;
    const node =
      repoType === 'AggregateAgentNodeRepo' ||
      repoType === 'ServiceAgentNodeRepo';
    const isAgent = 'agentName' in release;
    const aggregate = 'aggregateName' in release;
    if (
      !repoType.startsWith(aggregate ? 'Aggregate' : 'Service') ||
      repoType.includes('Agent') !== isAgent
    ) {
      return yield* makeZerospinError('system-spec-not-accepted');
    }
    const utils = repoNames[repoType];
    const key: Readonly<Record<string, unknown>> =
      yield* utils.parseName(repoName);
    const ownerMatches = aggregate
      ? key.aggregateName === release.aggregateName &&
        (node || key.aggregateVersion === release.aggregateVersion)
      : key.serviceName === release.serviceName &&
        (node || key.serviceVersion === release.serviceVersion);
    if (
      key.systemId !== systemId ||
      !ownerMatches ||
      (isAgent &&
        (key.agentName !== release.agentName ||
          (!node && key.agentVersion !== release.agentVersion)))
    ) {
      return yield* makeZerospinError('system-spec-not-accepted');
    }
    const hash = readCurrentSystemSpecHash(db);
    if (!hash) return yield* makeZerospinError('system-spec-not-accepted');
    if (isAgent && isAgentWakePaused(kv, release)) {
      return yield* makeZerospinError('agent-node-deployment-pending');
    }
    const pins = readHostedPins(kv, hash);
    if (!hasHostedPin(scope, versionId, pins)) {
      const retained = yield* findHostedOwnerSpec(db, kv, scope, versionId);
      if (retained)
        return yield* registerRepo({
          db,
          systemSpecHash: retained.hash,
          registration,
        });
      if (node && isAgent) {
        const latest = readLastAgentPin(kv, release);
        const selected = pins.some(
          ({ release: other }) =>
            'agentName' in other &&
            other.agentName === release.agentName &&
            (aggregate
              ? 'aggregateName' in other &&
                other.aggregateName === release.aggregateName
              : 'serviceName' in other &&
                other.serviceName === release.serviceName),
        );
        if (!selected && latest && hasHostedPin(scope, versionId, [latest])) {
          return release.agentVersion;
        }
      }
      return yield* makeZerospinError(
        isAgent ? 'agent-node-deployment-pending' : 'system-spec-not-accepted',
      );
    }
    return yield* registerRepo({ db, systemSpecHash: hash, registration });
  },
);
