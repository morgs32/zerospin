import { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';

import { expireScheduledReservationV1 } from '../contracts/aggregate/expireScheduledReservationV1.ts';
import { agentReservationV1 } from '../models/agentReservationV1.ts';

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
      dueAt: ({ row }) => row.expiresAt,
    },
  },
});
