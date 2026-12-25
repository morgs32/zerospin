import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountSystemActorV2 } from './accountSystemActorV2.ts';

export const accountV2 = makeAggregate({
  definition: { name: 'account' },
  version: 2,
  actors: {
    system: accountSystemActorV2,
  },
  models: {},
});
