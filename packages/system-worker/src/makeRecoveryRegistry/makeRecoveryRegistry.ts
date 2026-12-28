import * as Effect from 'effect/Effect';
import invariant from 'tiny-invariant';

import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';

export const makeRecoveryRegistry = <SERVICES>(
  repoAlarms: IRepoAlarms<SERVICES>,
) => {
  const deliveries = new Map<
    string,
    {
      pending: () => boolean;
      start: () => void;
    }
  >();
  repoAlarms.attach({
    readNextWakeAt() {
      for (const delivery of deliveries.values()) {
        if (delivery.pending()) return Date.now() + 1_000;
      }
      return null;
    },
    background() {
      const ready = [];
      for (const delivery of deliveries.values()) {
        if (delivery.pending()) ready.push(delivery.start);
      }
      return ready;
    },
  });

  function registerDrain(
    name: string,
    pending: () => boolean,
    start: () => void,
  ) {
    invariant(
      !deliveries.has(name),
      `Recovery operation already registered: ${name}`,
    );
    deliveries.set(name, { pending, start });
  }

  const start: (operation: Effect.Effect<void, unknown>) => void =
    repoAlarms.start;
  return {
    start,
    commitWithRecovery: repoAlarms.commitWithRecovery,
    registerDrain,
    register(
      name: string,
      operation: Effect.Effect<void, unknown, SERVICES>,
      pending: () => boolean,
    ): void {
      let live = false;
      let retryAt = 0;
      const run = operation.pipe(
        Effect.onExit(exit =>
          Effect.sync(() => {
            live = false;
            retryAt = exit._tag === 'Failure' ? Date.now() + 1_000 : 0;
          }),
        ),
      );
      registerDrain(
        name,
        () => live || pending(),
        () => {
          if (live || retryAt > Date.now()) return;
          live = true;
          repoAlarms.start(run);
        },
      );
    },
  };
};

export type IRecoveryRegistry<SERVICES = unknown> = ReturnType<
  typeof makeRecoveryRegistry<SERVICES>
>;
