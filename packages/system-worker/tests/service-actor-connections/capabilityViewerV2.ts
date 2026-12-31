import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import * as Effect from 'effect/Effect';

import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { capabilityViewerV1 } from '../declarations/serviceActors/capabilityViewerV1.ts';

import { renewSelectedReservationV2 } from './renewSelectedReservationV2.ts';
export const capabilityViewerV2 = upgradeActor({
  from: capabilityViewerV1,
  version: 2,
  session: {
    initialize: {
      command: performReservationWorkV1,
      payload: ({ identity }) =>
        Effect.succeed({
          reservationId: identity.userId,
          expiresAt: 60000,
          mode: 'success',
        }),
    },
  },
  contracts: { renewSelectedReservation: renewSelectedReservationV2 },
});
