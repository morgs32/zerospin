import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { bookingClerkV1 } from './bookingClerkV1.ts';

export const bookingClerkV2 = upgradeActor({
  from: bookingClerkV1,
  authentication: {
    ...bookingClerkV1.authentication,
    identity: makeIdentity({ selectionId: primitives.text() }),
    authenticate: () => Effect.die('replay fixture does not authenticate'),
  },
  accessSchema: Schema.Struct({ station: Schema.NullOr(Schema.String) }),
  authorize: () => Effect.die('Actor 2 has no live release'),
  up: {
    identity: ({ reservationId }) => {
      if (reservationId === 'rsv_denied') {
        throw new Error('The denied Actor ran a receiving adapter');
      }
      return { selectionId: reservationId };
    },
    access: ({ desk }) => ({ station: desk }),
  },
  down: {
    identity: ({ selectionId }) => ({ reservationId: selectionId }),
    access: ({ station }) => ({ desk: station }),
  },
  selections: {
    reservation: bookingClerkV1.db.findMany(reservationV1, {
      where: { id: { eq: sql.placeholder('selectionId') } },
    }),
  },
  guards: {
    bookClerkReservation: ({ access }) =>
      Effect.gen(function* () {
        const station = yield* access.station;
        if (station !== null && station !== 'remote') {
          return yield* makeZerospinError('clerk-station-invalid');
        }
      }),
  },
});
