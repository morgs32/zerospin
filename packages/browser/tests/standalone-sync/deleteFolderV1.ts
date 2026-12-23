import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import * as Effect from 'effect/Effect';

import { folderV1 } from './folderV1.ts';

export const deleteFolderV1 = makeAggregateContractRelease(
  defineAggregateContract('deleteFolder'),
  {
    version: 1,
    payload: {},
    operations: { remove: folderV1.operations.delete },
    program: Effect.fn('standaloneSyncFixture.deleteFolder')(function* (props) {
      const { operations } = props;
      yield* operations.remove({ resourceId: 'fld_docs' });
    }),
  },
);
