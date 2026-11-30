import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { fileReferenceV1 } from './fileReferenceV1.ts';
import { membershipV1 } from './membershipV1.ts';
import { setFileReferenceV1 } from './setFileReferenceV1.ts';
import { setMembershipV1 } from './setMembershipV1.ts';
import { teamMemberV1 } from './teamMemberV1.ts';

export const teamV1 = makeAggregateRelease(defineAggregate({ name: 'team' }), {
  version: 1,
  models: { membership: membershipV1, fileReference: fileReferenceV1 },
  system: {
    setMembership: setMembershipV1,
    setFileReference: setFileReferenceV1,
  },
  actors: { teamMember: teamMemberV1 },
});
