import {
  defineAggregateContract,
  makeContract,
  prefixId,
  primitives,
} from '@zerospin/sdk';

import { membershipV1 } from '../models/membershipV1.ts';

export const writeBrowserScheduleMarkerV1 = makeContract({
  definition: defineAggregateContract('writeBrowserScheduleMarker'),
  version: 1,
  payload: { userId: primitives.text() },
  models: {},
  operations: { addMember: membershipV1.operations.create },
  program: ({ operations, payload }) =>
    operations.addMember({
      resourceId: prefixId(membershipV1, payload.userId),
      attributes: payload,
    }),
});
