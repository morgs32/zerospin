import { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';

import { pinnedNewerRelease } from './checkoutV2.ts';
import { payment } from './paymentV1.ts';

export const paymentReviewer = makeAggregateAgentRelease({
  aggregateName: 'checkout',
  aggregateVersion: 2,
  agentName: 'payment-reviewer',
  agentVersion: 1,
  commandSchedules: {
    reviewScheduledPayment: {
      contract: pinnedNewerRelease.contracts.reviewScheduledPayment,
      model: payment,
      fields: ['decision', 'createdAt'],
      dueAt: ({ row }) =>
        row.decision === 'pending' ? row.createdAt.getTime() : null,
    },
  },
});
