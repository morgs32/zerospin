import { defineAggregateContract, makeContract } from '@zerospin/sdk';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Replay against the same message model as the Organization Session.
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';

export const removeMessageV1 = makeContract({
  definition: defineAggregateContract('removeMessage'),
  version: 1,
  payload: {},
  operations: { remove: messageV1.operations.delete },
  program: Effect.fn('removeMessage')(function* (props) {
    const { operations } = props;
    yield* operations.remove({ resourceId: 'msg_one' });
  }),
});
