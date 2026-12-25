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
  up: ({ identity, claims }) => ({
    identity: {
      userId:
        identity.accountId === Unrecorded
          ? Unrecorded
          : identity.accountId.toLowerCase(),
      organizationId: claims.role === 'legacy' ? Unrecorded : 'staff',
    },
    claims: { badge: claims.role === 'guest' ? Unrecorded : claims.role },
  }),
  down: ({ identity, claims }) => ({
    identity: { accountId: identity.userId },
    claims: { role: claims.badge === 'unknown' ? Unrecorded : claims.badge },
  }),
  contracts: { sendMessage: sendMessageV2 },
  guards: {
    sendMessage: ({ claims }) =>
      claims.badge === 'writer'
        ? Effect.void
        : Effect.die('wrong adapted facts'),
  },
});
