import type { IDb } from '@zerospin/core/drizzle/types';
import type { IRepoRegistration } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import { aggregateActorVersionArchiveNameUtils } from '../AggregateActorVersionArchive/aggregateActorVersionArchiveName.js';
import { aggregateActorVersionChainNameUtils } from '../AggregateActorVersionChain/aggregateActorVersionChainName.js';
import { aggregateActorVersionRepoNameUtils } from '../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import { aggregateAgentNodeRepoMigratableDORepoConfig } from '../AggregateAgentNodeRepo/aggregateAgentNodeRepoMigratableDORepoConfig.js';
import { aggregateAgentVersionChainNameUtils } from '../AggregateAgentVersionChain/aggregateAgentVersionChainName.js';
import { aggregateAgentVersionRepoNameUtils } from '../AggregateAgentVersionRepo/aggregateAgentVersionRepoName.js';
import { aggregateVersionArchiveNameUtils } from '../AggregateVersionArchive/aggregateVersionArchiveName.js';
import { aggregateVersionChainNameUtils } from '../AggregateVersionChain/aggregateVersionChainName.js';
import { aggregateVersionRepoNameUtils } from '../AggregateVersionRepo/aggregateVersionRepoName.js';
import { serviceActorVersionArchiveNameUtils } from '../ServiceActorVersionArchive/serviceActorVersionArchiveName.js';
import { serviceActorVersionChainNameUtils } from '../ServiceActorVersionChain/serviceActorVersionChainName.js';
import { serviceActorVersionRepoNameUtils } from '../ServiceActorVersionRepo/serviceActorVersionRepoName.js';
import { serviceAgentNodeRepoMigratableDORepoConfig } from '../ServiceAgentNodeRepo/serviceAgentNodeRepoMigratableDORepoConfig.js';
import { serviceAgentVersionChainNameUtils } from '../ServiceAgentVersionChain/serviceAgentVersionChainName.js';
import { serviceAgentVersionRepoNameUtils } from '../ServiceAgentVersionRepo/serviceAgentVersionRepoName.js';
import { serviceVersionArchiveNameUtils } from '../ServiceVersionArchive/serviceVersionArchiveName.js';
import { serviceVersionChainNameUtils } from '../ServiceVersionChain/serviceVersionChainName.js';
import { serviceVersionRepoNameUtils } from '../ServiceVersionRepo/serviceVersionRepoName.js';

import { getAcceptedSystemSpec } from './getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { isAgentWakePaused } from './hostedAgentWakeGate.js';
import {
  readHostedPins,
  readLastAgentPin,
  type IHostedReleaseScope,
} from './hostedCatalog.js';
import { registerRepo } from './registerRepo/registerRepo.js';
import { readCurrentSystemSpecHash } from './requireAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from './systemRepoDbConfig.js';

const names = {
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

function exactPin(
  scope: IHostedReleaseScope,
  versionId: string,
  pins: ReturnType<typeof readHostedPins>,
) {
  return pins.some(
    pin =>
      typeof pin.installationId === 'string' &&
      pin.installationId === scope.installationId &&
      pin.buildSha256 === scope.buildSha256 &&
      pin.versionId === versionId &&
      isEqual(pin.release, scope.release),
  );
}

export const getHostedSystemSpec = Effect.fn('SystemRepo.getHostedSystemSpec')(
  function* (
    db: IDb<typeof systemRepoDbConfig>,
    kv: DurableObjectStorage['kv'],
    scope: IHostedReleaseScope,
    versionId: string,
  ) {
    const hash = readCurrentSystemSpecHash(db);
    if (!hash || !exactPin(scope, versionId, readHostedPins(kv, hash))) {
      return yield* makeZerospinError('system-spec-not-accepted');
    }
    const spec = yield* getAcceptedSystemSpec({ db, selection: hash });
    if (!spec) return yield* makeZerospinError('system-spec-not-accepted');
    return spec;
  },
);

export const registerHostedRepo = Effect.fn('SystemRepo.registerHostedRepo')(
  function* (
    db: IDb<typeof systemRepoDbConfig>,
    kv: DurableObjectStorage['kv'],
    systemId: string,
    scope: IHostedReleaseScope,
    registration: IRepoRegistration,
    versionId: string,
  ) {
    const { release } = scope;
    const { repoType, repoName } = registration;
    if (
      !Object.hasOwn(names, repoType) ||
      !Array.isArray(registration.tableNames) ||
      !registration.tableNames.every(name => typeof name === 'string')
    ) {
      return yield* makeZerospinError('system-spec-invalid');
    }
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
    const utils = names[repoType as keyof typeof names];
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
    if (!exactPin(scope, versionId, pins)) {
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
        if (!selected && latest && exactPin(scope, versionId, [latest])) {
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
