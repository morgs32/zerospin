import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { accountV1 as nativeAccountV1 } from '../native-system-api/accountV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { agentReservation: agentReservationV1 },
  actors: {},
  api: nativeAccountV1.api,
});
