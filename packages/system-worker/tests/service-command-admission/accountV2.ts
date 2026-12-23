import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { recordAggregateValueV3 } from './recordAggregateValueV3.ts';

export const accountV2 = makeAggregateRelease(
  { name: 'account' },
  {
    version: 2,
    actors: {},
    models: {},
    system: { recordValue: recordAggregateValueV3 },
  },
);
