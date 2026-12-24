import { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';

import { observeReservationExpiryV1 } from '../declarations/contracts/service/observeReservationExpiryV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

export const projectionReader = makeServiceAgentRelease({
  serviceName: 'reservations',
  serviceVersion: 1,
  agentName: 'projection-reader',
  agentVersion: 1,
  commandSchedules: {
    observeReservationExpiry: {
      contract: observeReservationExpiryV1,
      model: reservationV1,
      fields: ['createdAt', 'updatedAt', 'expiresAt'],
      dueAt: ({ row }) =>
        row.expiresAt > row.createdAt.getTime() ? row.expiresAt : null,
    },
  },
});
