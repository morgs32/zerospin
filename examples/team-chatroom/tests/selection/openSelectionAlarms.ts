import { makeRecoveryRegistry } from '@zerospin/system-worker/makeRecoveryRegistry/makeRecoveryRegistry';
import { Effect, FiberSet } from 'effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Real alarm dispatch with isolated in-memory storage.
import { makeRepoAlarms } from '../../../../packages/system-worker/src/makeDORepo/makeRepoAlarms.ts';

export const openSelectionAlarms = Effect.gen(function* () {
  let wakeAt: number | null = null;
  const running = yield* FiberSet.make();
  const alarms = makeRepoAlarms<never>(
    {
      getAlarm: async () => wakeAt,
      setAlarm: async date => {
        wakeAt = Number(date);
      },
      deleteAlarm: async () => {
        wakeAt = null;
      },
    },
    yield* FiberSet.runtime(running)(),
  );
  return {
    alarms,
    settled: FiberSet.awaitEmpty(running),
    recoveryRegistry: makeRecoveryRegistry(alarms),
    wakeAt: () => wakeAt,
  };
});
