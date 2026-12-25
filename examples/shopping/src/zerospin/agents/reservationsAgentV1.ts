import { makeServiceAgentRelease } from '@zerospin/sdk/server';

import { expireReservationV1 } from '../services/promotion/ExpireReservationV1';
import { promotionReservationV1 } from '../services/promotion/models/promotionReservation/PromotionReservationV1';
import { reservationExpiry } from '../services/promotion/promotionPolicy';

export const reservationsAgentV1 = makeServiceAgentRelease({
  serviceName: 'promotion',
  serviceVersion: 1,
  agentVersion: 1,
  agentName: 'reservations',
  commandSchedules: {
    expireReservation: {
      contract: expireReservationV1,
      model: promotionReservationV1,
      fields: ['status', 'purchaseId', 'expiresAt'],
      dueAt: ({ row }) => reservationExpiry(row),
    },
  },
});
