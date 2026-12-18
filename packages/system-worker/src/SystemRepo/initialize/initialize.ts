import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { makeFn, type IRpcEnvelope } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

import { AggregateChain } from '../../AggregateChain/AggregateChain.js';
import { getAggregateVersionRepo } from '../../AggregateVersionRepo/getAggregateVersionRepo.js';
import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getServiceChain } from '../../ServiceChain/getServiceChain.js';
import { getServiceVersionRepo } from '../../ServiceVersionRepo/getServiceVersionRepo.js';
import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import { getAggregateIds } from '../getAggregateIds/getAggregateIds.js';
import { retryFailedAggregateInstallations } from '../registerSystemSpec/recordAgentInstallations.js';
import { requireCurrentSystemSpec } from '../requireAcceptedSystemSpec.js';
import {
  PENDING_OWNER_INITIALIZATION,
  type systemRepoDbConfig,
} from '../systemRepoDbConfig.js';

import { initializeAgentNodes } from './initializeAgentNodes.js';
import {
  hasPendingAgentSubscriptionCleanup,
  retireAgentProducers,
} from './retireAgents.js';

const readInitializationSpec = Effect.fn('SystemRepo.readInitializationSpec')(
  function* (props: { db: IDb<typeof systemRepoDbConfig> }) {
    const { db } = props;
    if (!env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY) return yield* getSystemSpec();
    const spec = yield* getAcceptedSystemSpec({ db, selection: undefined });
    if (!spec) return yield* makeZerospinError('system-spec-not-accepted');
    return spec;
  },
);

/** Confirm the selected Agents on their Chains before reporting the catalog ready. */
const activateSelectedAgents = Effect.fn('SystemRepo.activateSelectedAgents')(
  function* (props: Parameters<typeof initializeAgentNodes>[0]) {
    const {
      db,
      system,
      systemId,
      kv,
      retryFailed = false,
      recoveryRegistry,
    } = props;
    yield* requireCurrentSystemSpec(db, system.hash);
    yield* retireAgentProducers({ db, system, systemId, kv });
    if (hasPendingAgentSubscriptionCleanup(db)) {
      yield* recoveryRegistry.hold('retireAgentSubscriptions');
    }
    const failures = yield* initializeAgentNodes({
      db,
      system,
      systemId,
      kv,
      recoveryRegistry,
      retryFailed,
    });
    yield* requireCurrentSystemSpec(db, system.hash);
    return failures;
  },
);

// The activation gate rejects before RPC dispatch. A disconnect or any
// unclassified startup error leaves the exact same hosted attempt resumable.
const awaitOwnerStartup = Effect.fn('SystemRepo.awaitOwnerStartup')(
  function* (props: {
    repo: { awaitStartup(): Promise<IRpcEnvelope<void, never>> };
    release: string;
  }) {
    const { repo, release } = props;
    yield* Effect.promise(() => repo.awaitStartup()).pipe(
      Effect.catchDefect(error =>
        env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY &&
        error instanceof Error &&
        error.message === 'hosted-owner-adapter-refused'
          ? Effect.fail(
              makeZerospinError({
                code: 'hosted-owner-adapter-refused',
                message: `Cannot initialize ${release}. Historical command adaptation failed.`,
              }),
            )
          : Effect.die(error),
      ),
      Effect.flatMap(readRpcEnvelope),
    );
  },
);

/** Each existing Aggregate has its own enrollment checkpoint and materialized history. */
const initializeHostedAggregates = Effect.fn(
  'SystemRepo.initializeHostedAggregates',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  systemId: string;
  system: ISystemSpec;
}) {
  const { db, systemId, system } = props;
  yield* Effect.all(
    mapValues(system.aggregates, (aggregate, aggregateName) =>
      Effect.gen(function* () {
        const ids = yield* getAggregateIds({ db, aggregateName });
        yield* Effect.forEach(
          ids,
          aggregateId =>
            Effect.gen(function* () {
              const key = { systemId, aggregateName, aggregateId };
              const chain = yield* AggregateChain.getRepo({ key });
              yield* Effect.promise(() => chain.enrollAggregateReleases()).pipe(
                Effect.flatMap(readRpcEnvelope),
              );
              for (const release of Object.values(aggregate.releases)) {
                const repo = yield* getAggregateVersionRepo({
                  key: { ...key, aggregateVersion: release.version },
                });
                yield* awaitOwnerStartup({
                  repo,
                  release: `Aggregate ${aggregateName}@${release.version}`,
                });
              }
            }),
          { concurrency: 8, discard: true },
        );
      }),
    ),
    { concurrency: 1 },
  );
});

/** Recover owners and registered Agent Node Repos before releasing the initialization hold. */
export const initializeOwners = makeFn('SystemRepo.initializeOwners')(
  function* (props: {
    systemId: string;
    kv: DurableObjectStorage['kv'];
    db: IDb<typeof systemRepoDbConfig>;
    recoveryRegistry: Pick<IRecoveryRegistry, 'release' | 'hold'>;
    system?: ISystemSpec;
    retryFailed?: boolean;
  }) {
    const {
      systemId,
      recoveryRegistry,
      db,
      kv,
      system: selected,
      retryFailed = false,
    } = props;
    const system = selected ?? (yield* readInitializationSpec({ db }));
    const activate = activateSelectedAgents({
      systemId,
      db,
      kv,
      recoveryRegistry,
      system,
      retryFailed,
    });
    yield* requireCurrentSystemSpec(db, system.hash);
    if (!kv.get(PENDING_OWNER_INITIALIZATION)) {
      // Verified reuse can still retry an Agent that failed on a later Aggregate.
      return yield* activate;
    }
    yield* Effect.all(
      mapValues(system.services, (_versions, serviceName) =>
        Effect.gen(function* () {
          const chain = yield* getServiceChain({
            key: { systemId, serviceName },
          });
          if (env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY) {
            yield* Effect.promise(() => chain.enrollServiceReleases()).pipe(
              Effect.flatMap(readRpcEnvelope),
            );
          } else {
            yield* Effect.promise(() => chain.awaitStartup()).pipe(
              Effect.flatMap(readRpcEnvelope),
            );
          }
        }),
      ),
      { concurrency: 1 },
    );
    yield* Effect.all(
      mapValues(system.services, (versions, serviceName) =>
        Effect.all(
          mapValues(versions.releases, serviceRelease =>
            Effect.gen(function* () {
              const repo = yield* getServiceVersionRepo({
                key: {
                  systemId,
                  serviceName,
                  serviceVersion: serviceRelease.version,
                },
              });
              yield* awaitOwnerStartup({
                repo,
                release: `Service ${serviceName}@${serviceRelease.version}`,
              });
            }),
          ),
          { concurrency: 1 },
        ),
      ),
      { concurrency: 1 },
    );
    if (env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY) {
      yield* initializeHostedAggregates({ db, systemId, system });
    }
    const failures = yield* activate;
    kv.delete(PENDING_OWNER_INITIALIZATION);
    yield* recoveryRegistry.release('initializeOwners');
    return failures;
  },
  (effect, { recoveryRegistry }) =>
    effect.pipe(
      Effect.catchIf(
        error =>
          error._tag === 'ZerospinError' &&
          error.code === 'hosted-owner-adapter-refused',
        // Keep the pending watermark so a later deployment must still initialize owners.
        error =>
          recoveryRegistry
            .release('initializeOwners')
            .pipe(Effect.as([error.message])),
      ),
    ),
);

/** Explicit RPC initialization acquires the same recovery hold as scheduled recovery. */
export const initialize = makeFn('SystemRepo.initialize')(function* (props: {
  retryLaterAggregates: boolean;
  systemId: string;
  kv: DurableObjectStorage['kv'];
  db: IDb<typeof systemRepoDbConfig>;
  recoveryRegistry: Pick<IRecoveryRegistry, 'hold' | 'release'>;
}) {
  const { systemId, recoveryRegistry, db, kv, retryLaterAggregates } = props;
  const system = yield* readInitializationSpec({ db });
  yield* requireCurrentSystemSpec(db, system.hash);
  if (retryLaterAggregates) {
    db.transaction(() => retryFailedAggregateInstallations(kv, system));
  }
  yield* recoveryRegistry.hold('initializeOwners');
  yield* requireCurrentSystemSpec(db, system.hash);
  kv.put(PENDING_OWNER_INITIALIZATION, system.hash);
  return yield* initializeOwners({
    systemId,
    recoveryRegistry,
    db,
    kv,
    system,
    retryFailed: true,
  });
});
