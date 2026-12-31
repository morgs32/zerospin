import { upgradeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';

import { findUsername, usersV1 } from './usersV1.ts';

export const usersV2 = upgradeService({
  version: 2,
  rebuildFrom: usersV1,
  api: {
    findUsername: {
      ...findUsername,
      execute: (_db: unknown, id: string) => Effect.succeed(id.toUpperCase()),
    },
  },
});
