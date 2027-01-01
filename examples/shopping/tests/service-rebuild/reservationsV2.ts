import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { upgradeService } from '@zerospin/core/service/make/makeService';
import { ContractError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { createReservationV1 } from '../../../../packages/system-worker/tests/service-publication/createReservationV1.ts';
import { reservationsV1 } from '../../../../packages/system-worker/tests/service-publication/reservationsV1.ts';

export const createReservationV2 = upgradeContract({
  from: createReservationV1,
  version: 2,
  failures: {
    refused: ContractError.schema({ code: 'reservation-expired-on-rebuild' }),
  },
  guard: ({ failures, payload }) =>
    payload.expiresAt < 0
      ? failures.refused.make({ message: 'V2 refuses expired reservations' })
      : Effect.void,
});

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  contracts: { createReservation: createReservationV2 },
});
