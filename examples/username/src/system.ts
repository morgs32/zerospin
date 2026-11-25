import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';

import { assetsV1 } from './assets/assetsV1';
import { userAggregateV1 } from './userAggregateV1';
import { userAggregateV2 } from './userAggregateV2';

export const system = makeSystem({
  name: 'username',
  services: { assets: { releases: { 1: assetsV1 } } },
  aggregates: {
    user: { releases: { 1: userAggregateV1, 2: userAggregateV2 } },
  },
});
