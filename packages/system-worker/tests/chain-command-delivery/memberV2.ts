import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { vi } from 'vitest';

import { member } from './memberV1.ts';

export const replayGuard = vi.fn();
export const memberV2 = upgradeActor({
  from: member,
  session: null,
  contracts: { update: null },
  accessSchema: Schema.Struct({ permission: Schema.NonEmptyString }),
  authorize: () => Effect.die('Replay must not call V2 authorization'),
  up: { access: ({ role }) => ({ permission: role }) },
  down: { access: ({ permission }) => ({ role: permission }) },
  guards: {
    update: ({ identity, claims, access }) =>
      Effect.gen(function* () {
        const permission = yield* access.permission;
        replayGuard(identity, claims, permission);
        if (permission === 'writer') {
          return yield* makeZerospinError('review-required');
        }
      }),
  },
});
