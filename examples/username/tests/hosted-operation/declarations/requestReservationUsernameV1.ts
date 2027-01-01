import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';

import { probeReservationWorkDefinitionV1 } from './probeReservationWorkDefinitionV1.ts';

export const requestReservationUsernameV1 = makeContract({
  definition: defineServiceContract('requestReservationUsername'),
  version: 1,
  payload: {
    reservationId: primitives.id({ abbreviation: 'rsv' }),
    userId: primitives.id({ abbreviation: 'usr' }),
  },
  operations: { probe: probeReservationWorkDefinitionV1.externalOperation },
  program: ({ operations, payload }) =>
    operations.probe({ payload: { ...payload, mode: 'success' } }),
});
