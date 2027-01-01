import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { createUserV1 } from '../../../src/createUserV1';
import { userAggregate } from '../../../src/userAggregateV1';
import { userV1 } from '../../../src/userV1';

export const unrelatedUserV1 = makeAggregate({
  definition: userAggregate,
  version: 1,
  actors: {},
  models: { user: userV1 },
  contracts: { createUser: createUserV1 },
});
