import { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';

import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { expireServiceReservationV1 } from './expireServiceReservationV1.ts';

export const reservationsExpiryV1 = makeServiceAgentRelease({
  serviceName: 'reservations',
  serviceVersion: 2,
  agentName: 'expiry',
  agentVersion: 1,
  commandSchedules: {
    expireReservation: {
      contract: expireServiceReservationV1,
      model: reservationV1,
      fields: ['expiresAt'],
      dueAt: ({ row }) => row.expiresAt,
    },
  },
});
