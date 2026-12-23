import { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';

import { expireServiceReservationV1 } from '../declarations/contracts/service/expireServiceReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { serviceExpiryScheduleState } from './serviceExpiryControls.ts';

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
      dueAt: ({ row }) => {
        serviceExpiryScheduleState.attempts.push(row.expiresAt);
        if (serviceExpiryScheduleState.failAt === row.expiresAt) {
          throw new Error('Invalid reservation deadline');
        }
        return serviceExpiryScheduleState.disabled || row.expiresAt <= 0
          ? null
          : row.expiresAt;
      },
    },
  },
});
