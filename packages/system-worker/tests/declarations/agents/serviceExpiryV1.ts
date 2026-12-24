import { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';

import { expireServiceReservationV1 } from '../contracts/service/expireServiceReservationV1.ts';
import { agentReservationV1 } from '../models/agentReservationV1.ts';

export const serviceExpiryV1 = makeServiceAgentRelease({
  serviceName: 'agent-reservations',
  serviceVersion: 1,
  agentName: 'service-expiry',
  agentVersion: 1,
  commandSchedules: {
    expireServiceReservation: {
      contract: expireServiceReservationV1,
      model: agentReservationV1,
      fields: ['expiresAt'],
      dueAt: ({ row }) => row.expiresAt,
    },
  },
});
