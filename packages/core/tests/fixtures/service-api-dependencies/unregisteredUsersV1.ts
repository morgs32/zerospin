import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { findUsername, users } from './usersV1.ts';

export const unregisteredUsersV1 = makeServiceRelease(users, {
  version: 1,
  models: {},
  api: { findUsername },
});
