import * as sdk from '@zerospin/sdk';

import { saveProfilesV1 } from '../selection-independent/saveProfilesV1.ts';
import { users } from '../selection/profileServiceV1.ts';

export const recordProfilesV1 = sdk.makeContract({
  definition: sdk.defineServiceContract('recordProfiles'),
  version: 1,
  payload: saveProfilesV1.payload,
  operations: {
    save: sdk.makeCommandOperation({
      destination: { service: users, version: 3 },
      contract: saveProfilesV1,
    }),
  },
  program: ({ operations, payload }) => operations.save({ payload }),
});
