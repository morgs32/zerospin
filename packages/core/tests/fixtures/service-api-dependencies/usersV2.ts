import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { findUsername, users, usersV1 } from './usersV1.ts';

export const usersV2 = makeServiceRelease(users, {
  version: 2,
  models: {},
  rebuildFrom: usersV1,
  api: { findUsername },
});
