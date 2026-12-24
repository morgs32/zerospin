import { makeServiceAgentRelease } from '@zerospin/core/agent/makeServiceAgentRelease';

import { expireServiceReservationV1 } from '../declarations/contracts/service/expireServiceReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { serviceExpiryScheduleState } from './serviceExpiryControls.ts';

export const serviceExpiryV2 = makeServiceAgentRelease({
  serviceName: 'agent-reservations',
  serviceVersion: 1,
  agentName: 'service-expiry',
  agentVersion: 2,
  commandSchedules: {
    expireServiceReservation: {
      contract: expireServiceReservationV1,
      model: agentReservationV1,
      fields: ['expiresAt'],
      dueAt: ({ row }) => {
        if (serviceExpiryScheduleState.failAt === row.expiresAt) {
          throw new Error('Agent initialization failed');
        }
        return serviceExpiryScheduleState.disabled || row.id !== 'arv_1'
          ? null
          : row.expiresAt;
      },
    },
  },
});
