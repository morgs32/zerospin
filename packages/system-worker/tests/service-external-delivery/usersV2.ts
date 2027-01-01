import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { upgradeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';

import { usersV1 } from './usersV1.ts';

const findUsername = usersV1.api.findUsername;

export const usersV2 = upgradeService({
  version: 2,
  rebuildFrom: usersV1,
  api: {
    findUsername: {
      input: findUsername.input,
      execute: (
        db: IContractReadDb<typeof usersV1.models>,
        input: typeof findUsername.input.Type,
      ) =>
        findUsername.execute(db, input).pipe(Effect.map(name => 'v2:' + name)),
    },
  },
});
