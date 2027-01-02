import { makeLimitedModel } from '@zerospin/sdk';

import { membership, membershipV1 } from './membershipV1.ts';

export const exposedMembershipV1 = makeLimitedModel({
  definition: membership,
  version: 1,
  attributes: { userId: membershipV1.attributes.userId },
  indexes: [],
});
