import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import * as Effect from 'effect/Effect';

import { completeCountV1 } from './completeCountV1.ts';
import { countReservationsDefinitionV1 } from './countReservationsDefinitionV1.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const countReservationsV1 = makeExternalContract({
  definition: countReservationsDefinitionV1,
  serviceApis: {
    reservations: { release: reservationsV1, methods: ['countReservations'] },
  },
  request: ({ serviceApis }) =>
    serviceApis.reservations
      .countReservations('all')
      .pipe(
        Effect.flatMap(result =>
          result._tag === 'Failure'
            ? Effect.fail(result.failure)
            : Effect.succeed(result.success.count),
        ),
      ),
  continuation: completeCountV1,
});
