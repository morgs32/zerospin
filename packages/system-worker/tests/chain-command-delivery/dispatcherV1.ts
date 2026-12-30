import { makeService } from '@zerospin/core/service/make/makeService';

import { confirmationV1 } from './confirmationV1.ts';
import { dispatcherSystemActorV1 } from './dispatcherSystemActorV1.ts';
import { dispatchOffset } from './dispatchServiceWithContinuationV1.ts';

export const dispatcherV1 = makeService({
  definition: { name: 'dispatcher' },
  version: 1,
  models: { confirmation: confirmationV1 },
  actors: {
    system: dispatcherSystemActorV1,
  },
  extensions: { dispatchWithContinuation: dispatchOffset },

  external: {},
});
