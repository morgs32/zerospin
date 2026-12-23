import { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';

import { expireScheduledReservationV1 } from '../declarations/contracts/aggregate/expireScheduledReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { aggregateExpiryScheduleState } from './aggregateExpiryControls.ts';

export const aggregateExpiryV1 = makeAggregateAgentRelease({
  aggregateName: 'agent-account',
  aggregateVersion: 1,
  agentName: 'aggregate-expiry',
  agentVersion: 1,
  commandSchedules: {
    expireScheduledReservation: {
      contract: expireScheduledReservationV1,
      model: agentReservationV1,
      fields: ['expiresAt'],
      dueAt: ({ row }) => {
        aggregateExpiryScheduleState.attempts.push(row.expiresAt);
        if (
          aggregateExpiryScheduleState.fail ||
          aggregateExpiryScheduleState.failAt === row.expiresAt
        ) {
          throw new Error('Invalid reservation deadline');
        }
        return aggregateExpiryScheduleState.disabled ? null : row.expiresAt;
      },
    },
  },
});
