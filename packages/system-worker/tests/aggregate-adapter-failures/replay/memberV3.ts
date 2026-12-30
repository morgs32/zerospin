import { Unrecorded } from '@zerospin/core/actor/Unrecorded';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { memberV2 } from './memberV2.ts';

export const memberV3 = upgradeActor({
  from: memberV2,
  accessSchema: Schema.Struct({
    permission: Schema.String,
    note: Schema.Null,
  }),
  authorize: () => Effect.succeed({ permission: 'writer', note: null }),
  up: {
    access: ({ role, note }) => ({ permission: role, note }),
  },
  down: {
    access: ({ permission, note }) =>
      ({
        role: permission,
        note,
        department: Unrecorded,
      }) as const,
  },
  guards: {
    sendMessage: ({ access }) =>
      Effect.gen(function* () {
        if (
          (yield* access.permission) !== 'writer' ||
          (yield* access.note) !== null
        ) {
          return yield* Effect.die('wrong twice-adapted access');
        }
      }),
  },
});
