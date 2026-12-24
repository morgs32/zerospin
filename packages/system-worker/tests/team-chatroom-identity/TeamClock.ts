import { WorkerEntrypoint } from 'cloudflare:workers';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

declare global {
  namespace Cloudflare {
    interface Env {
      TEAM_CLOCK: Service<TeamClock>;
    }
  }
}

const clock = Effect.runSync(Clock.Clock);
const live = clock.currentTimeMillisUnsafe;

/* The Team release owns the live sockets in a separate workerd isolate. */
export class TeamClock extends WorkerEntrypoint {
  setTime(millis: number | null) {
    clock.currentTimeMillisUnsafe = millis === null ? live : () => millis;
  }
}
