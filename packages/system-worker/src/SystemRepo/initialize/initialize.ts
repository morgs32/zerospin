import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { mapValues } from 'es-toolkit';

import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { ServiceChains } from '../../repoServices/ServiceChains.js';
import { ServiceVersionRepos } from '../../repoServices/ServiceVersionRepos.js';
import { getAcceptedSystemSpec } from '../getAcceptedSystemSpec/getAcceptedSystemSpec.js';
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
  function* (db: IDb<typeof systemRepoDbConfig>) {
    if (!env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY) return yield* getSystemSpec();
    const spec = yield* getAcceptedSystemSpec({ db, selection: undefined });
    if (!spec) return yield* makeZerospinError('system-spec-not-accepted');
    return spec;
  },
);

/** Both deployment paths must observe every replacement activation and every explicit removal. */
export const activateSelectedAgents = Effect.fn(
  'SystemRepo.activateSelectedAgents',
)(function* (props: Parameters<typeof initializeAgentNodes>[0]) {
  const { db, system, recoveryRegistry } = props;
  yield* requireCurrentSystemSpec(db, system.hash);
  yield* retireAgentProducers(props);
  if (hasPendingAgentSubscriptionCleanup(db)) {
    yield* recoveryRegistry.hold('retireAgentSubscriptions');
  }
  const failures = yield* initializeAgentNodes(props);
  yield* requireCurrentSystemSpec(db, system.hash);
  return failures;
});

/** Recover owners and registered Agent Node Repos before releasing the initialization hold. */
export const initializeOwners = makeFn('SystemRepo.initializeOwners')(
  function* (props: {
    systemId: string;
    kv: DurableObjectStorage['kv'];
    db: IDb<typeof systemRepoDbConfig>;
    recoveryRegistry: Pick<IRecoveryRegistry, 'release' | 'hold'>;
    retryFailed?: boolean;
  }) {
    const { systemId, recoveryRegistry, db, kv } = props;
    const system = yield* readInitializationSpec(db);
    yield* requireCurrentSystemSpec(db, system.hash);
    const serviceChains = yield* ServiceChains;
    const serviceVersionRepos = yield* ServiceVersionRepos;
    yield* Effect.all(
      mapValues(system.services, (_versions, serviceName) =>
        Effect.gen(function* () {
          const chain = yield* serviceChains.getRepo({
            key: { systemId, serviceName },
          });
          yield* Effect.promise(() => chain.awaitStartup()).pipe(
            Effect.flatMap(readRpcEnvelope),
          );
        }),
      ),
      { concurrency: 1 },
    );
    yield* Effect.all(
      mapValues(system.services, (versions, serviceName) =>
        Effect.all(
          mapValues(versions.releases, serviceRelease =>
            Effect.gen(function* () {
              const repo = yield* serviceVersionRepos.getRepo({
                key: {
                  systemId,
                  serviceName,
                  serviceVersion: serviceRelease.version,
                },
              });
              yield* Effect.promise(() => repo.awaitStartup()).pipe(
                Effect.flatMap(readRpcEnvelope),
              );
            }),
          ),
          { concurrency: 1 },
        ),
      ),
      { concurrency: 1 },
    );
    const failures = yield* activateSelectedAgents({ ...props, system });
    kv.delete(PENDING_OWNER_INITIALIZATION);
    yield* recoveryRegistry.release('initializeOwners');
    return failures;
  },
);

/** Explicit RPC initialization acquires the same recovery hold as scheduled recovery. */
export const initialize = makeFn('SystemRepo.initialize')(function* (props: {
  retryLaterAggregates: boolean;
  systemId: string;
  kv: DurableObjectStorage['kv'];
  db: IDb<typeof systemRepoDbConfig>;
  recoveryRegistry: Pick<IRecoveryRegistry, 'hold' | 'release'>;
}) {
  const { recoveryRegistry, db, kv, retryLaterAggregates } = props;
  const system = yield* readInitializationSpec(db);
  yield* requireCurrentSystemSpec(db, system.hash);
  if (retryLaterAggregates) {
    db.transaction(() => retryFailedAggregateInstallations(kv, system));
  }
  yield* recoveryRegistry.hold('initializeOwners');
  yield* requireCurrentSystemSpec(db, system.hash);
  kv.put(PENDING_OWNER_INITIALIZATION, system.hash);
  return yield* initializeOwners({ ...props, retryFailed: true });
});
