import { makeAggregateExternalContractRelease } from '@zerospin/core/contracts/make/makeAggregateExternalContractRelease';
import * as Effect from 'effect/Effect';

import { completeCountV1 } from './completeCountV1.ts';
import { countReservationsDefinitionV1 } from './countReservationsDefinitionV1.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const countReservationsV1 = makeAggregateExternalContractRelease(
  countReservationsDefinitionV1,
  {
    serviceApis: {
      reservations: { release: reservationsV1, methods: ['countReservations'] },
    },
    request: ({ serviceApis }) =>
      serviceApis.reservations
        .countReservations('all')
        .pipe(Effect.map(result => result.count)),
    onSuccess: {
      contract: completeCountV1,
      payload: ({ response }) => ({ count: response }),
    },
    onFailure: { contract: completeCountV1, payload: () => ({ count: -1 }) },
  },
);
