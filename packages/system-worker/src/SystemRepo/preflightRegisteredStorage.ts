import type { IDb } from '@zerospin/core/drizzle/types';
import { systemWorkerStorageLayoutMismatch } from '@zerospin/core/system/ownerReleaseDeployment';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import { aggregateAgentRepoMigratableDORepoConfig } from '../AggregateAgentRepo/aggregateAgentRepoMigratableDORepoConfig.js';
import { getAggregateAgentRepo } from '../AggregateAgentRepo/getAggregateAgentRepo.js';
import { getServiceAgentRepo } from '../ServiceAgentRepo/getServiceAgentRepo.js';
import { serviceAgentRepoMigratableDORepoConfig } from '../ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig.js';

import { getAcceptedSystemSpec } from './getAcceptedSystemSpec/getAcceptedSystemSpec.js';
import type { preflightRepoRegistrations } from './preflightRepoRegistrations.js';
import type { systemRepoDbConfig } from './systemRepoDbConfig.js';

/**
 * Inspect the actual fixed schema, installation tables and ledger while the
 * selected namespace is still reachable. Cold inspection must never register
 * the child or call its startup hooks.
 */
export const preflightRegisteredStorage = Effect.fn(
  'SystemRepo.preflightRegisteredStorage',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  candidate: ISystemSpec | undefined;
  registrations: Effect.Success<ReturnType<typeof preflightRepoRegistrations>>;
}) {
  const { db, registrations, candidate } = props;
  if (!registrations.length) return;
  const spec = yield* getAcceptedSystemSpec({ db, selection: undefined });
  // A removed Agent can return to the same registered address.
  const selections = [spec, candidate];
  yield* Effect.forEach(
    registrations,
    ({ repoType, repoName, resolve }) =>
      Effect.gen(function* () {
        const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
        let preflight;
        if (resolve) {
          const repo = yield* resolve();
          preflight = () => repo.preflightStorage();
        } else if (repoType === 'AggregateAgentRepo') {
          const key =
            yield* aggregateAgentRepoMigratableDORepoConfig.nameUtils.parseName(
              repoName,
            );
          if (
            !selections.some(
              selection =>
                selection?.aggregateAgents[key.aggregateName]?.[key.agentName],
            )
          ) {
            return;
          }
          if (routing) {
            preflight = () => routing.preflightAgentStorage(key);
          } else {
            const repo = yield* getAggregateAgentRepo({ key });
            preflight = () => repo.preflightStorage();
          }
        } else {
          const key =
            yield* serviceAgentRepoMigratableDORepoConfig.nameUtils.parseName(
              repoName,
            );
          if (
            !selections.some(
              selection =>
                selection?.serviceAgents[key.serviceName]?.[key.agentName],
            )
          ) {
            return;
          }
          if (routing) {
            preflight = () => routing.preflightAgentStorage(key);
          } else {
            const repo = yield* getServiceAgentRepo({ key });
            preflight = () => repo.preflightStorage();
          }
        }
        // Rejected RPCs stay transport failures. A failed ledger read also
        // leaves compatibility unknown, even when the child answered.
        const envelope = yield* Effect.promise(preflight);
        const success = yield* readRpcEnvelope(envelope).pipe(
          Effect.catch(error => {
            const incompatible = [
              'db-schema-mismatch',
              'migratable-do-repo-storage-reset-required',
              'migratable-do-repo-history-invalid',
              'migratable-do-repo-migrations-invalid',
            ].includes(error.code);
            if (!incompatible && routing) return Effect.die(error);
            return Effect.fail(
              incompatible || error.code === 'rpc-envelope-invalid'
                ? systemWorkerStorageLayoutMismatch(
                    repoName,
                    error.message ?? error.code,
                  )
                : error,
            );
          }),
        );
        if (success !== undefined) {
          const detail = 'an invalid preflightStorage success value';
          if (routing) return yield* Effect.die(new Error(detail));
          return yield* systemWorkerStorageLayoutMismatch(repoName, detail);
        }
      }),
    { discard: true, concurrency: 8 },
  );
});
