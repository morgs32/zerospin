import { Unrecorded } from '@zerospin/core/actor/Unrecorded';
import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { bookingClerkV2 } from './bookingClerkV2.ts';

export const bookingClerkV3 = upgradeActor({
  from: bookingClerkV2,
  accessSchema: Schema.Struct({
    ...bookingClerkV2.accessSchema.fields,
    note: Schema.NullOr(Schema.String),
  }),
  authorize: ({ identity }) =>
    identity.selectionId === 'rsv_legacy' ||
    identity.selectionId === 'rsv_denied'
      ? Effect.die('The newer Actor reauthorized a replay')
      : Effect.succeed({
          station: identity.selectionId === 'rsv_remote' ? 'remote' : null,
          note: null,
        }),
  up: { access: ({ station }) => ({ station, note: Unrecorded }) },
  down: {
    access: ({ station }) =>
      station === 'remote' ? DownAdapterRefused : { station },
  },
});
