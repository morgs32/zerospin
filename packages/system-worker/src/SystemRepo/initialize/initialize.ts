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
import { requireCurrentSystemSpec } from '../requireAcceptedSystemSpec.js';
import {
  PENDING_OWNER_INITIALIZATION,
  type systemRepoDbConfig,
} from '../systemRepoDbConfig.js';

import { initializeAgentNodes } from './initializeAgentNodes.js';
import {
  hasPendingAgentRetirements,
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

/** Recover owners and registered Agent Node Repos in declaration order and release the lease only after completion. */
export const initializeOwners = makeFn('SystemRepo.initializeOwners')(
  function* (props: {
    systemId: string;
    kv: DurableObjectStorage['kv'];
    db: IDb<typeof systemRepoDbConfig>;
    recoveryRegistry: Pick<IRecoveryRegistry, 'release' | 'hold'>;
    retryFailed?: boolean;
  }) {
    const { systemId, recoveryRegistry } = props;
    const system = yield* readInitializationSpec(props.db);
    yield* requireCurrentSystemSpec(props.db, system.hash);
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
    yield* retireAgentProducers(props.db, systemId);
    if (hasPendingAgentRetirements(props.db)) {
      yield* recoveryRegistry.hold('retireAgentSubscriptions');
    }
    const failures = yield* initializeAgentNodes({ ...props, system });
    yield* requireCurrentSystemSpec(props.db, system.hash);
    props.kv.delete(PENDING_OWNER_INITIALIZATION);
    yield* recoveryRegistry.release('initializeOwners');
    return failures;
  },
);

/** Explicit RPC initialization acquires the same recovery hold as scheduled recovery. */
export const initialize = makeFn('SystemRepo.initialize')(function* (props: {
  systemId: string;
  kv: DurableObjectStorage['kv'];
  db: IDb<typeof systemRepoDbConfig>;
  recoveryRegistry: Pick<IRecoveryRegistry, 'hold' | 'release'>;
}) {
  const { recoveryRegistry } = props;
  const system = yield* readInitializationSpec(props.db);
  yield* requireCurrentSystemSpec(props.db, system.hash);
  yield* recoveryRegistry.hold('initializeOwners');
  props.kv.put(PENDING_OWNER_INITIALIZATION, true);
  return yield* initializeOwners({ ...props, retryFailed: true });
});
