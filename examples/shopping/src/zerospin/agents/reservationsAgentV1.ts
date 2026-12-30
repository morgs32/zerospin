import { makeServiceAgentRelease } from '@zerospin/sdk/server';

import { expireReservationV1 } from '../services/marketplace/ExpireReservationV1';
import { promotionReservationV1 } from '../services/marketplace/models/promotionReservation/PromotionReservationV1';
import { reservationExpiry } from '../services/marketplace/promotionPolicy';

export const reservationsAgentV1 = makeServiceAgentRelease({
  serviceName: 'marketplace',
  serviceVersion: 1,
  agentVersion: 1,
  agentName: 'reservations',
  commandSchedules: {
    expireReservation: {
      contract: expireReservationV1,
      model: promotionReservationV1,
      fields: ['status', 'expiresAt'],
      dueAt: ({ row }) => reservationExpiry(row),
    },
  },
});
