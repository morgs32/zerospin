import * as Effect from 'effect/Effect';
import invariant from 'tiny-invariant';

import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';

export const makeRecoveryRegistry = <SERVICES>(
  repoAlarms: IRepoAlarms<SERVICES>,
) => {
  const holds = new Set<string>();
  const operations = new Map<string, Effect.Effect<void, unknown, SERVICES>>();
  repoAlarms.attach({
    readNextWakeAt: () => (holds.size ? Date.now() + 1_000 : null),
    operations: () => operations.values(),
  });

  return {
    hold: Effect.fn('RecoveryRegistry.hold')(function* (name: string) {
      holds.add(name);
      yield* repoAlarms.reconcile(true);
    }),
    release: Effect.fn('RecoveryRegistry.release')(function* (name: string) {
      holds.delete(name);
      yield* repoAlarms.reconcile(holds.size > 0);
    }),
    register(
      name: string,
      operation: Effect.Effect<void, unknown, SERVICES>,
    ): void {
      invariant(
        !operations.has(name),
        `Recovery operation already registered: ${name}`,
      );
      operations.set(name, operation);
    },
  };
};

export type IRecoveryRegistry<SERVICES = unknown> = ReturnType<
  typeof makeRecoveryRegistry<SERVICES>
>;
