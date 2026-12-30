import { makeService } from '@zerospin/core/service/make/makeService';

import { recordServiceValueV2 } from './recordServiceValueV2.ts';

export const historyV2 = makeService({
  definition: { name: 'history' },
  version: 2,
  models: {},
  contracts: { recordValue: recordServiceValueV2 },
});
