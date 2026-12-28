import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import * as Effect from 'effect/Effect';

import { postV1 } from './contracts/postV1.ts';
import { roomV1 } from './roomV1.ts';

export const roomV2 = upgradeAggregate({
  version: 2,
  branchFrom: roomV1,
  extensions: {
    post: makeAggregateContractExtension(postV1, {
      models: {},
      operations: {},
      program: Effect.fn(function* ({ payload, failures }) {
        if (payload.body.length > 20) {
          return yield* failures.tooLong.make({
            message: 'At most twenty characters.',
          });
        }
      }),
    }),
  },
});
