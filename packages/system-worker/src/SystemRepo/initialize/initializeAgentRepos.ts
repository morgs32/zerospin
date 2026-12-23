import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Schedule from 'effect/Schedule';

import type { IExpectedAgentInstallation } from '../../agentRepo/agentRuntimeTypes.js';
import { getAggregateAgentRepo } from '../../AggregateAgentRepo/getAggregateAgentRepo.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getServiceAgentRepo } from '../../ServiceAgentRepo/getServiceAgentRepo.js';
import {
  installationPrefix,
  type IPendingAgentInstallation,
} from '../registerSystemSpec/recordAgentInstallations.js';
import { requireCurrentSystemSpec } from '../requireAcceptedSystemSpec.js';
import type { systemRepoDbConfig } from '../systemRepoDbConfig.js';

import { acknowledgeAgentRetirements } from './retireAgents.js';

/** Resolve a fresh Repo stub on retry. Cloudflare can assign the new SystemRepo before the Repo. */
const initializeAgentRepo = Effect.fn('SystemRepo.initializeAgentRepo')(
  function* <E>(props: {
    getRepo: Effect.Effect<
      Pick<
        Effect.Success<ReturnType<typeof getAggregateAgentRepo>>,
        'initialize'
      >,
      E
    >;
    binding: IExpectedAgentInstallation;
    retryFailed: boolean;
    checkCurrentSelection: ReturnType<typeof requireCurrentSystemSpec>;
  }) {
    const { getRepo, binding, retryFailed, checkCurrentSelection } = props;
    const attempt = Effect.gen(function* () {
      const repo = yield* getRepo;
      yield* checkCurrentSelection;
      return yield* Effect.promise(() =>
        repo.initialize(retryFailed, binding),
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
    return yield* attempt.pipe(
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
  },
);

/*
 * SystemRepo waits for the AgentRepos selected at registration. A lost
 * activation reply leaves work here for the next initialization.
 *
 * 1. Capture the installations for this SystemSpec.
 * 2. Initialize each Repo at its stable address.
 * 3. Release predecessor subscriptions after activation.
 * 4. Report failures and any work added during the calls.
 */
export const initializeAgentRepos = Effect.fn(
  'SystemRepo.initializeAgentRepos',
)(function* (props: {
  systemId: string;
  db: IDb<typeof systemRepoDbConfig>;
  kv: DurableObjectStorage['kv'];
  recoveryRegistry: Pick<IRecoveryRegistry, 'commitWithRecovery'>;
  retryFailed?: boolean;
  system: ISystemSpec;
}) {
  const {
    db,
    systemId,
    system,
    kv,
    retryFailed = false,
    recoveryRegistry,
  } = props;

  // 1 — An old deployment must leave the new selection intact.
  const checkCurrentSelection = requireCurrentSystemSpec(db, system.hash);
  yield* checkCurrentSelection;
  const pending = new Map(
    kv.list<IPendingAgentInstallation>({ prefix: installationPrefix }),
  );

  // 2 — Versions bind the installation. Changing one reuses the same Repo.
  const errors = yield* Effect.forEach(
    pending,
    ([key, { retryFailed: requested, ...installation }]) =>
      Effect.gen(function* () {
        const { agentName, agentVersion } = installation;
        const service = 'serviceName' in installation;
        const binding = service
          ? { serviceVersion: installation.serviceVersion, agentVersion }
          : { aggregateVersion: installation.aggregateVersion, agentVersion };
        const repo = service
          ? getServiceAgentRepo({
              key: {
                systemId,
                serviceName: installation.serviceName,
                agentName,
              },
            })
          : getAggregateAgentRepo({
              key: {
                systemId,
                aggregateName: installation.aggregateName,
                aggregateId: installation.aggregateId,
                agentName,
              },
            });
        const error = yield* initializeAgentRepo({
          getRepo: repo,
          binding,
          retryFailed: retryFailed || requested === true,
          checkCurrentSelection,
        });
        if (error !== null) return `${JSON.stringify(installation)}: ${error}`;

        // 3 — Recheck after the RPC. Clearing the work and allowing cleanup must agree.
        yield* checkCurrentSelection.pipe(
          Effect.map(() =>
            db.transaction(tx => {
              acknowledgeAgentRetirements(
                tx,
                installation,
                agentVersion - 1,
                kv,
              );
              kv.delete(key);
            }),
          ),
          recoveryRegistry.commitWithRecovery,
        );
        return null;
      }).pipe(Effect.exit),
    { concurrency: 8 },
  );

  // 4 — A recorded deadline error needs an explicit retry. RPC failures propagate.
  const failures: string[] = [];
  for (const result of errors) {
    if (Exit.isFailure(result)) return yield* Effect.failCause(result.cause);
    if (result.value !== null) failures.push(result.value);
  }
  // An equal registration can enqueue a later Aggregate while these RPCs are in flight.
  const covered = Array.from(kv.list({ prefix: installationPrefix })).every(
    ([key]) => pending.has(key),
  );
  return { failures, covered };
});
