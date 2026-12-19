import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { mailboxModelV1 } from './mailboxModelV1.ts';

export const appendV1 = makeAggregateContractRelease(
  defineAggregateContract('append'),
  {
    version: 1,
    payload: { value: primitives.text() },
    models: { mailbox: { model: mailboxModelV1, fields: ['messages'] } },
    operations: { update: mailboxModelV1.operations.update },
    program: Effect.fn(function* (props) {
      const { db, payload, operations } = props;
      const mailbox = yield* db
        .findFirstOrThrow(mailboxModelV1)
        .pipe(Effect.orDie);
      yield* operations.update({
        resourceId: mailbox.id,
        attributes: { messages: [...mailbox.messages, payload.value] },
      });
    }),
  },
);
