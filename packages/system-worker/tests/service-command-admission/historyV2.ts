import { makeService } from '@zerospin/core/service/make/makeService';

import { historySystemActorV2 } from './historySystemActorV2.ts';

export const historyV2 = makeService({
  definition: { name: 'history' },
  version: 2,
  models: {},
  actors: {
    system: historySystemActorV2,
  },
});
