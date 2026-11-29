import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { asc, eq, or } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schedule from 'effect/Schedule';

import type { IExpectedAgentInstallation } from '../../agentNodeRepo/agentNodeRuntimeTypes.js';
import { aggregateAgentNodeRepoMigratableDORepoConfig } from '../../AggregateAgentNodeRepo/aggregateAgentNodeRepoMigratableDORepoConfig.js';
import { getAggregateAgentNodeRepo } from '../../AggregateAgentNodeRepo/getAggregateAgentNodeRepo.js';
import { getServiceAgentNodeRepo } from '../../ServiceAgentNodeRepo/getServiceAgentNodeRepo.js';
import { serviceAgentNodeRepoMigratableDORepoConfig } from '../../ServiceAgentNodeRepo/serviceAgentNodeRepoMigratableDORepoConfig.js';
import { highestSelectedAgentVersions } from '../registerSystemSpec/checkAgentSelections.js';
import { readAcceptedSystemSpecs } from '../registerSystemSpec/readAcceptedSystemSpecs.js';
import { requireCurrentSystemSpec } from '../requireAcceptedSystemSpec.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

type IAggregateNodeKey = Parameters<typeof getAggregateAgentNodeRepo>[0]['key'];
type IServiceNodeKey = Parameters<typeof getServiceAgentNodeRepo>[0]['key'];

/** Resolve a fresh Node stub on retry. Cloudflare can assign the new SystemRepo before the Node. */
const initializeNode = Effect.fn('SystemRepo.initializeNode')(function* <E>(
  getRepo: Effect.Effect<
    Pick<
      Effect.Success<ReturnType<typeof getAggregateAgentNodeRepo>>,
      'initialize'
    >,
    E
  >,
  binding: IExpectedAgentInstallation,
  retryFailed: boolean,
  checkCurrentSelection: ReturnType<typeof requireCurrentSystemSpec>,
  removedAgentVersion: number | undefined,
  kv: DurableObjectStorage['kv'],
  stoppedVersionKey: string,
) {
  // A later deployment may retire the private binding after the Node confirms
  // its producer transition. A re-added installation always has a higher version.
  if (
    removedAgentVersion !== undefined &&
    kv.get<number>(stoppedVersionKey) === removedAgentVersion
  ) {
    return null;
  }
  const attempt = Effect.gen(function* () {
    const node = yield* getRepo;
    yield* checkCurrentSelection;
    return yield* Effect.promise(() =>
      node.initialize(retryFailed, binding, removedAgentVersion),
    ).pipe(
      Effect.catchDefect(error =>
        error instanceof Error &&
        error.message === 'agent-node-deployment-pending'
          ? Effect.fail(makeZerospinError('agent-node-deployment-pending'))
          : Effect.die(error),
      ),
      Effect.flatMap(readRpcEnvelope),
    );
  });
  // Allow the default five-minute assignment window. Retry only this specific
  // mismatch, including its constructor rejection before an RPC can respond.
  const error = yield* attempt.pipe(
    Effect.retry({
      schedule: Schedule.spaced('1 second'),
      times: 310,
      while: error =>
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'agent-node-deployment-pending',
    }),
  );
  if (error === null && removedAgentVersion !== undefined) {
    yield* checkCurrentSelection;
    kv.put(stoppedVersionKey, removedAgentVersion);
  }
  return error;
});

/** Initialize every selected Agent and retained Node Repo, stopping installations whose declarations were deleted. */
export const initializeAgentNodes = Effect.fn(
  'SystemRepo.initializeAgentNodes',
)(function* (props: {
  systemId: string;
  db: IDb<typeof systemRepoDbConfig>;
  kv: DurableObjectStorage['kv'];
  retryFailed?: boolean;
  system: ISystemSpec;
}) {
  const { db, systemId, system } = props;
  const checkCurrentSelection = requireCurrentSystemSpec(db, system.hash);
  yield* checkCurrentSelection;
  const serviceNodes = new Map<string, IServiceNodeKey>();
  const aggregateNodes = new Map<string, IAggregateNodeKey>();
  const aggregates = db
    .select()
    .from(systemRepoDbConfig.schema.aggregates)
    .orderBy(
      asc(systemRepoDbConfig.schema.aggregates.aggregateName),
      asc(systemRepoDbConfig.schema.aggregates.aggregateId),
    )
    .all();

  const serviceKeys = Object.entries(system.serviceAgents).flatMap(
    ([serviceName, agents]) =>
      Object.keys(agents).map(agentName => ({
        systemId,
        serviceName,
        agentName,
      })),
  );
  for (const key of serviceKeys) {
    const name =
      yield* serviceAgentNodeRepoMigratableDORepoConfig.nameUtils.makeName(key);
    serviceNodes.set(name, key);
  }
  for (const aggregate of aggregates) {
    const agents = system.aggregateAgents[aggregate.aggregateName] ?? {};
    for (const agentName of Object.keys(agents)) {
      const key = { systemId, ...aggregate, agentName };
      const name =
        yield* aggregateAgentNodeRepoMigratableDORepoConfig.nameUtils.makeName(
          key,
        );
      aggregateNodes.set(name, key);
    }
  }

  const registeredNodes = db
    .select()
    .from(systemRepoDbConfig.schema.repos)
    .where(
      or(
        eq(systemRepoDbConfig.schema.repos.repoType, 'AggregateAgentNodeRepo'),
        eq(systemRepoDbConfig.schema.repos.repoType, 'ServiceAgentNodeRepo'),
      ),
    )
    .orderBy(asc(systemRepoDbConfig.schema.repos.repoName))
    .all();
  for (const registration of registeredNodes) {
    if (registration.repoType === 'AggregateAgentNodeRepo') {
      const key =
        yield* aggregateAgentNodeRepoMigratableDORepoConfig.nameUtils.parseName(
          registration.repoName,
        );
      if (key.systemId !== systemId) {
        return yield* makeZerospinError('agent-owner-unavailable');
      }
      aggregateNodes.set(registration.repoName, key);
    } else if (registration.repoType === 'ServiceAgentNodeRepo') {
      const key =
        yield* serviceAgentNodeRepoMigratableDORepoConfig.nameUtils.parseName(
          registration.repoName,
        );
      if (key.systemId !== systemId) {
        return yield* makeZerospinError('agent-owner-unavailable');
      }
      serviceNodes.set(registration.repoName, key);
    }
  }

  // Only removals need retained selections. All instances of an Aggregate share
  // one owner-scoped Agent version, so read and index its history once per initialization.
  const removedVersions = yield* Effect.cached(
    readAcceptedSystemSpecs(db).pipe(
      Effect.map(({ retained }) => ({
        aggregates: highestSelectedAgentVersions(
          retained.map(spec => spec.aggregateAgents),
        ),
        services: highestSelectedAgentVersions(
          retained.map(spec => spec.serviceAgents),
        ),
      })),
    ),
  );

  const failures: string[] = [];
  for (const [repoName, key] of serviceNodes) {
    const binding =
      system.serviceAgents[key.serviceName]?.[key.agentName] ?? null;
    const error = yield* initializeNode(
      getServiceAgentNodeRepo({ key }),
      binding,
      props.retryFailed ?? false,
      checkCurrentSelection,
      binding === null
        ? (yield* removedVersions).services
            .get(key.serviceName)
            ?.get(key.agentName)
        : undefined,
      props.kv,
      'stopped-ServiceAgentNodeRepo:' + repoName,
    );
    if (error !== null) failures.push(`${key.agentName}: ${error}`);
  }
  for (const [repoName, key] of aggregateNodes) {
    const binding =
      system.aggregateAgents[key.aggregateName]?.[key.agentName] ?? null;
    const error = yield* initializeNode(
      getAggregateAgentNodeRepo({ key }),
      binding,
      props.retryFailed ?? false,
      checkCurrentSelection,
      binding === null
        ? (yield* removedVersions).aggregates
            .get(key.aggregateName)
            ?.get(key.agentName)
        : undefined,
      props.kv,
      'stopped-AggregateAgentNodeRepo:' + repoName,
    );
    if (error !== null) failures.push(`${key.agentName}: ${error}`);
  }
  return failures;
});
