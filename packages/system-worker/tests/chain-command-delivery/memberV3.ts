import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import { vi } from 'vitest';

import { memberV2 } from './memberV2.ts';

export const replayGuardV3 = vi.fn();
export const memberV3 = upgradeActor({
  from: memberV2,
  guards: {
    update: ({ identity, claims, payload, access }) =>
      Effect.gen(function* () {
        replayGuardV3(
          identity,
          claims,
          payload,
          yield* access.permission,
          yield* Clock.currentTimeMillis,
        );
      }),
  },
});
