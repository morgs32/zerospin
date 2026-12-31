import {
  defineServiceContract,
  makeContract,
  prefixId,
  primitives,
} from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

import { profile } from '../selection/profileV1.ts';

export const saveProfilesV1 = makeContract({
  definition: defineServiceContract('saveProfiles'),
  version: 1,
  payload: {
    organizationId: primitives.text(),
    suffix: primitives.text(),
  },
  operations: { create: profile.operations.create },
  program: Effect.fn('saveProfiles')(function* ({ operations, payload }) {
    for (const [userId, username] of [
      ['alice', 'Alice'],
      ['bob', 'Bob'],
    ] as const) {
      yield* operations.create({
        resourceId: prefixId(profile, userId + payload.suffix),
        attributes: { organizationId: payload.organizationId, username },
      });
    }
  }),
});
