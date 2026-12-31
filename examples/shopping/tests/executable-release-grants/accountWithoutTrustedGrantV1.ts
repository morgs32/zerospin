import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { accountMemberV1 } from './accountMemberV1.ts';
import { expireAggregateReservationV1 } from './expireAggregateReservationV1.ts';

export const accountWithoutTrustedGrantV1 = makeAggregate({
  definition: { name: 'account' },
  version: 1,
  models: { reservation: reservationV1 },
  actors: { member: accountMemberV1 },
  contracts: { expireReservation: expireAggregateReservationV1 },
});
