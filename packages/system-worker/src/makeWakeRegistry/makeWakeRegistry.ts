import type * as Effect from 'effect/Effect';
import invariant from 'tiny-invariant';

import type { IRepoAlarms } from '../makeDORepo/makeRepoAlarms.js';

export type IWakeRegistration<SERVICES = unknown> = {
  readonly readNextWakeAt: () => number | null;
  readonly run: Effect.Effect<void, unknown, SERVICES>;
};

export const makeWakeRegistry = <SERVICES>(
  repoAlarms: IRepoAlarms<SERVICES>,
) => {
  const registrations = new Map<string, IWakeRegistration<SERVICES>>();
  repoAlarms.attach({
    readNextWakeAt() {
      let next: number | null = null;
      for (const registration of registrations.values()) {
        const deadline = registration.readNextWakeAt();
        if (deadline !== null && (next === null || deadline < next)) {
          next = deadline;
        }
      }
      return next;
    },
    // A pass also checks the current installation and catches up the selected view.
    agentWakes: () =>
      Array.from(registrations.values(), registration => registration.run),
  });

  return {
    register(name: string, registration: IWakeRegistration<SERVICES>): void {
      invariant(
        !registrations.has(name),
        `Wake operation already registered: ${name}`,
      );
      registrations.set(name, registration);
    },
    commitWithRecovery: repoAlarms.commitWithRecovery,
    reconcile: repoAlarms.reconcile,
  };
};

export type IWakeRegistry<SERVICES = unknown> = ReturnType<
  typeof makeWakeRegistry<SERVICES>
>;
