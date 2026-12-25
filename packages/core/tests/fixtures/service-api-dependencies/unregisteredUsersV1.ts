import { makeService } from '@zerospin/core/service/make/makeService';

import { findUsername, users } from './usersV1.ts';

export const unregisteredUsersV1 = makeService({
  definition: users,
  version: 1,
  models: {},
  api: { findUsername },
});
