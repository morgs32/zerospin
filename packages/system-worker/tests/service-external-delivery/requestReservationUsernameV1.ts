import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { primitives } from '@zerospin/shapes';

import { probeReservationWorkDefinitionV1 } from './probeReservationWorkDefinitionV1.ts';

export const requestReservationUsernameV1 = makeServiceContractRelease(
  defineServiceContract('requestReservationUsername'),
  {
    version: 1,
    payload: {
      reservationId: primitives.id({ abbreviation: 'rsv' }),
      userId: primitives.id({ abbreviation: 'usr' }),
    },
    operations: { probe: probeReservationWorkDefinitionV1.externalOperation },
    program: ({ operations, payload }) =>
      operations.probe({ payload: { ...payload, mode: 'success' } }),
  },
);
