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
  accessSchema: Schema.Struct({
    role: Schema.String,
    note: Schema.Null,
    department: Schema.NullOr(Schema.String),
  }),
  authorize: () =>
    authorize().pipe(
      Effect.map(({ permission, note }) => ({
        role: permission,
        note,
        department: null,
      })),
    ),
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
    access: ({ permission, note }) =>
      ({
        role: permission,
        note,
        department: Unrecorded,
      }) as const,
  },
  down: {
    identity: ({ userId }) => ({ accountId: userId }),
    claims: ({ badge }) => ({ role: badge === 'unknown' ? Unrecorded : badge }),
    access: ({ role, note }) => ({ permission: role, note }),
  },
  contracts: { sendMessage: sendMessageV2 },
  guards: {
    sendMessage: ({ claims, access }) =>
      Effect.gen(function* () {
        const { department } = access;
        if (claims.badge !== 'writer' || (yield* access.note) !== null) {
          return yield* Effect.die('wrong adapted facts');
        }
        if ((yield* access.role) !== 'writer') yield* department;
      }),
  },
});
