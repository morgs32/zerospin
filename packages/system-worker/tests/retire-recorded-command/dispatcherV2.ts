import { makeService } from '@zerospin/core/service/make/makeService';

import { dispatcherSystemActorV2 } from './dispatcherSystemActorV2.ts';

export const dispatcherV2 = makeService({
  definition: { name: 'dispatcher' },
  version: 2,
  models: {},
  actors: {
    system: dispatcherSystemActorV2,
  },
});
