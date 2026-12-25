import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import * as Effect from 'effect/Effect';
import { vi } from 'vitest';

import { member } from './memberV1.ts';
import { update } from './updateV1.ts';

export const replayGuard = vi.fn();
export const memberV2 = upgradeActor({
  from: member,
  session: null,
  deprecated: { contracts: { update } },
  guards: {
    update: ({ identity, claims, access }) =>
      Effect.gen(function* () {
        replayGuard(identity, claims, yield* access.role);
      }),
  },
});
