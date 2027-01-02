import type { ISystemSpec } from '@zerospin/core/system/types';
import * as Effect from 'effect/Effect';

import { initializeOwners } from '../src/SystemRepo/initialize/initialize.ts';
import type { SystemRepo } from '../src/SystemRepo/SystemRepo.ts';
import { runWorkerPromise } from '../src/workerConfiguration/workerConfiguration.ts';

export async function initializeRetirementSpec(
  instance: SystemRepo,
  storage: DurableObjectStorage,
  system: ISystemSpec,
) {
  const failures = await runWorkerPromise(
    initializeOwners({
      system,
      systemId: instance.key.systemId,
      db: instance.db,
      kv: storage.kv,
      joinOwnerStartup: (_pending, startup) =>
        Effect.promise(() => runWorkerPromise(Effect.exit(startup))).pipe(
          Effect.flatMap(exit => exit),
        ),
    }),
  );
  if (failures.length) throw new Error(failures.join('\n'));
}
