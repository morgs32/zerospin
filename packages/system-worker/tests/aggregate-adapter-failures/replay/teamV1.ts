import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberV1 } from './memberV1.ts';
import { teamSystemV1 } from './teamSystemV1.ts';

export const teamV1 = makeAggregate({
  definition: { name: 'team' },
  version: 1,
  models: {},
  actors: { system: teamSystemV1, member: memberV1 },
});
