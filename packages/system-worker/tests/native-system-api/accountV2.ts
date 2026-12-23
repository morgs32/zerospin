import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { changeAggregateReservationV1 } from '../declarations/contracts/aggregate/changeAggregateReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { accountV1 } from './accountV1.ts';
import { holderV2 } from './holderV2.ts';

export const accountV2 = makeAggregateRelease(accountAggregate, {
  version: 2,
  rebuildFrom: accountV1,
  models: { agentReservation: agentReservationV1 },
  actors: { holder: holderV2 },
  system: { changeAggregateReservation: changeAggregateReservationV1 },
});
