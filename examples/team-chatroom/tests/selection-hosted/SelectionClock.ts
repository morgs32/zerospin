import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Clock from 'effect/Clock';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';

declare global {
  namespace Cloudflare {
    interface Env {
      SELECTION_CLOCK: Service<SelectionClock>;
    }
  }
}

// The publisher runs in a separate release Worker. Hold one admission sleep
// there, leaving recovery alarms, retry cooldowns and subsequent RPCs live.
const clock = Effect.runSync(Clock.Clock);
const sleep = clock.sleep;
let scheduled = 0;
let pending: { signal: AbortSignal; resolve: () => void } | undefined;

// Observe the release Worker's real alarm without invoking recovery from the test.
const fired = new Set<string>();
export function observePublisherAlarm(repo: {
  name: string;
  alarm(): Promise<void>;
}) {
  const alarm = repo.alarm;
  repo.alarm = async function () {
    const deadline = pending;
    await alarm.call(this);
    if (deadline && deadline === pending) fired.add(this.name);
  };
}

export class SelectionClock extends WorkerEntrypoint {
  holdDeadline() {
    clock.sleep = duration => {
      if (Duration.toMillis(duration) !== 30_000) {
        return sleep.call(clock, duration);
      }
      // Count at the publisher. A duplicate RPC may still be in transit
      // when the receiver checks how many requests it has seen.
      scheduled++;
      if (scheduled > 1) return sleep.call(clock, duration);
      // Resolve a promise so the timeout resumes in the publisher's request.
      return Effect.promise(signal => {
        const gate = Promise.withResolvers<void>();
        pending = { signal, resolve: gate.resolve };
        return gate.promise;
      });
    };
  }

  alarmFired(name: string) {
    return fired.has(name);
  }

  expireDeadline() {
    if (scheduled !== 1 || !pending || pending.signal.aborted) {
      throw new Error(
        `Expected one pending 30-second admission deadline, scheduled ${scheduled}`,
      );
    }
    this.resetDeadline();
  }

  resetDeadline() {
    fired.clear();
    clock.sleep = sleep;
    scheduled = 0;
    pending?.resolve();
    pending = undefined;
  }
}
