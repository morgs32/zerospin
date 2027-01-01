import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { probeReservationWorkDefinitionV2 } from './probeReservationWorkDefinitionV2.ts';

export const performReservationWorkV2 = makeContract({
  definition: defineServiceContract('performReservationWork'),
  version: 1,
  payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
  operations: { probe: probeReservationWorkDefinitionV2.externalOperation },
  program: ({ operations, payload }) =>
    operations.probe({ payload: { ...payload, mode: 'success' } }),
});
