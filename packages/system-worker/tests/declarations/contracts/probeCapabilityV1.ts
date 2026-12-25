import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';

import { reservationV1 as reservation } from '../models/reservationV1.ts';

export const probeCapabilityV1 = makeContract({
  definition: defineServiceContract('probeCapability'),
  version: 1,
  payload: {},
  models: {
    reservation: {
      model: reservation,
      fields: ['createdAt', 'updatedAt', 'expiresAt'],
    },
  },
  program: () => Effect.void,
});
