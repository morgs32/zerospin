import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { teamMemberV1 } from './teamMemberV1.ts';

export const teamV1 = makeAggregateRelease(defineAggregate({ name: 'team' }), {
  version: 1,
  models: {},
  actors: { teamMember: teamMemberV1 },
});
