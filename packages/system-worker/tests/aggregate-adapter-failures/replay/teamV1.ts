import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberV1 } from './memberV1.ts';
import { sendMessageV1 } from './sendMessageV1.ts';

export const teamV1 = makeAggregate({
  definition: { name: 'team' },
  version: 1,
  models: {},
  actors: { member: memberV1 },
  contracts: { sendMessage: sendMessageV1 },
});
