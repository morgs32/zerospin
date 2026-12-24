import { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';

import { expireScheduledReservationV1 } from '../declarations/contracts/aggregate/expireScheduledReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { aggregateExpiryScheduleState } from './aggregateExpiryControls.ts';

export const aggregateExpiryV2 = makeAggregateAgentRelease({
  aggregateName: 'agent-account',
  aggregateVersion: 1,
  agentName: 'aggregate-expiry',
  agentVersion: 2,
  commandSchedules: {
    expireScheduledReservation: {
      contract: expireScheduledReservationV1,
      model: agentReservationV1,
      fields: ['expiresAt'],
      dueAt: ({ row }) => {
        if (aggregateExpiryScheduleState.fail) {
          throw new Error('Agent initialization failed');
        }
        return aggregateExpiryScheduleState.disabled || row.id !== 'arv_1'
          ? null
          : row.expiresAt;
      },
    },
  },
});
