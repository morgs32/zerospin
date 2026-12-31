import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { reserveBatch } from '../../../../packages/system-worker/tests/aggregate-time/reserveBatchV1.ts';
import { reservationV1 } from '../../../../packages/system-worker/tests/declarations/models/reservationV1.ts';

import { accountMemberV1 } from './accountMemberV1.ts';
import { accountWithoutTrustedGrantV1 } from './accountWithoutTrustedGrantV1.ts';
import { expireAggregateReservationV1 } from './expireAggregateReservationV1.ts';

export const accountV1 = makeAggregate({
  definition: accountWithoutTrustedGrantV1.definition,
  version: 1,
  models: { reservation: reservationV1 },
  actors: { member: accountMemberV1 },
  contracts: { reserveBatch, expireReservation: expireAggregateReservationV1 },
});
