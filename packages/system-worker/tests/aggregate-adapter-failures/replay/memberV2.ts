import { Unrecorded } from '@zerospin/core/actor/Unrecorded';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { authenticate, authorize, memberV1 } from './memberV1.ts';
import { chatIdentity, sendMessageV2 } from './sendMessageV2.ts';

export const memberV2 = upgradeActor({
  from: memberV1,
  authentication: {
    identity: chatIdentity,
    credentialsSchema: Schema.String,
    claimsSchema: Schema.Struct({ badge: Schema.String }),
    authenticate,
  },
  authorize: () => authorize(),
  up: {
    identity: ({ accountId }) => {
      const userId =
        accountId === Unrecorded ? Unrecorded : accountId.toLowerCase();
      // V1 used the legacy account namespace before recording organizations.
      return {
        userId,
        organizationId:
          userId === Unrecorded || userId.startsWith('legacy-')
            ? Unrecorded
            : 'staff',
      };
    },
    claims: ({ role }) => ({ badge: role === 'guest' ? Unrecorded : role }),
  },
  down: {
    identity: ({ userId }) => ({ accountId: userId }),
    claims: ({ badge }) => ({ role: badge === 'unknown' ? Unrecorded : badge }),
  },
  contracts: { sendMessage: sendMessageV2 },
  guards: {
    sendMessage: ({ claims }) =>
      claims.badge === 'writer'
        ? Effect.void
        : Effect.die('wrong adapted facts'),
  },
});
