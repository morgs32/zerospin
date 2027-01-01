import { systemWorkerStorageLayoutMismatch } from '@zerospin/core/system/ownerReleaseDeployment';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import type { preflightRepoRegistrations } from './preflightRepoRegistrations.js';

/**
 * Inspect the actual fixed schema, installation tables and ledger while the
 * selected namespace is still reachable. Cold inspection must never register
 * the child or call its startup hooks.
 */
export const preflightRegisteredStorage = Effect.fn(
  'SystemRepo.preflightRegisteredStorage',
)(function* (
  registrations: Effect.Success<ReturnType<typeof preflightRepoRegistrations>>,
) {
  yield* Effect.forEach(
    registrations,
    ({ repoName, resolve }) =>
      Effect.gen(function* () {
        const routing = env.ZEROSPIN_HOSTED_INSTANCE_ROUTING;
        const repo = yield* resolve();
        // Rejected RPCs stay transport failures. A failed ledger read also
        // leaves compatibility unknown, even when the child answered.
        const envelope = yield* Effect.promise(() => repo.preflightStorage());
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
