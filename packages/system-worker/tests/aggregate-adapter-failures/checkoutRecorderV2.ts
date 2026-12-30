import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { Unrecorded } from '@zerospin/core/actor/Unrecorded';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { checkoutStatusV1 } from './checkoutStatusV1.ts';
import { stableOlderRelease } from './checkoutV1.ts';

export const checkoutRecorderV2 = upgradeActor({
  from: stableOlderRelease.actors.recorder,
  accessSchema: Schema.Struct({
    entitlement: Schema.Literals(['legacy', 'modern-only', 'reader']),
    note: Schema.Null,
  }),
  authorize: ({ identity, db }) =>
    Effect.gen(function* () {
      if (identity.userId.startsWith('old-')) {
        return yield* Effect.die('Checkout V2 policy ran for a V1 original');
      }
      if (identity.userId === 'new-revoked') {
        const finished = yield* db.findFirst(checkoutStatusV1, {
          where: { id: 'chs_finished' },
        });
        if (finished) return yield* new ActorAccessDenied();
      }
      return {
        entitlement: identity.userId === 'new-nova' ? 'modern-only' : 'legacy',
        note: null,
      } as const;
    }),
  up: {
    access: ({ canRecord, note }) =>
      ({
        entitlement:
          canRecord === Unrecorded
            ? Unrecorded
            : canRecord
              ? 'legacy'
              : 'reader',
        note,
      }) as const,
  },
  down: {
    identity: ({ userId }) => {
      if (userId === 'new-revoked') {
        throw new Error('Checkout replay ran an adapter for an Actor denial');
      }
      return { userId };
    },
    access: ({
      entitlement,
      note,
    }):
      | typeof DownAdapterRefused
      | {
          canRecord: boolean | typeof Unrecorded;
          note: null | typeof Unrecorded;
        } =>
      entitlement === 'modern-only'
        ? DownAdapterRefused
        : {
            canRecord:
              entitlement === Unrecorded
                ? Unrecorded
                : entitlement === 'legacy',
            note,
          },
  },
  guards: {
    recordCheckoutNote: ({ access, failures }) =>
      Effect.gen(function* () {
        const entitlement = yield* access.entitlement;
        const note = yield* access.note;
        if (entitlement === undefined || note !== null) {
          return yield* failures.forbidden.make({});
        }
      }),
  },
});
