import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { bookingClerkV3 } from '../../../../packages/system-worker/tests/service-replay/bookingClerkV3.ts';

export const bookingClerkV4 = upgradeActor({
  from: bookingClerkV3,
  guards: {
    bookClerkReservation: ({ access }) =>
      Effect.gen(function* () {
        if ((yield* access.station) === null) {
          return yield* makeZerospinError('clerk-station-required');
        }
      }),
  },
});
