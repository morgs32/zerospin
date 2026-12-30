import { makeService } from '@zerospin/core/service/make/makeService';

import { confirmationV1 } from './confirmationV1.ts';
import {
  dispatchOffset,
  dispatchWithContinuation,
} from './dispatchServiceWithContinuationV1.ts';
import { dispatchServiceWorkV1 } from './dispatchServiceWorkV1.ts';

export const dispatcherV1 = makeService({
  definition: { name: 'dispatcher' },
  version: 1,
  models: { confirmation: confirmationV1 },
  contracts: {
    dispatchWork: dispatchServiceWorkV1,
    dispatchWithContinuation,
  },
  extensions: { dispatchWithContinuation: dispatchOffset },

  external: {},
});
