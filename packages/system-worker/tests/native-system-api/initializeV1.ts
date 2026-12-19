import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { mailboxModelV1 } from './mailboxModelV1.ts';

export const initializeV1 = makeAggregateContractRelease(
  defineAggregateContract('initialize'),
  {
    version: 1,
    payload: { organizationId: primitives.text() },
    operations: { create: mailboxModelV1.operations.create },
    program: Effect.fn(function* (props) {
      const { payload, operations } = props;
      yield* operations.create({
        resourceId: 'box_mailbox',
        attributes: { organizationId: payload.organizationId, messages: [] },
      });
    }),
  },
);
