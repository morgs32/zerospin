import { makeAggregateAgentRelease } from '@zerospin/core/agent/makeAggregateAgentRelease';

import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { expireAggregateReservationV1 } from './expireAggregateReservationV1.ts';

export const accountExpiryV1 = makeAggregateAgentRelease({
  aggregateName: 'account',
  aggregateVersion: 2,
  agentName: 'expiry',
  agentVersion: 1,
  commandSchedules: {
    expireReservation: {
      contract: expireAggregateReservationV1,
      model: reservationV1,
      fields: ['expiresAt'],
      dueAt: ({ row }) => row.expiresAt,
    },
  },
});
