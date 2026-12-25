import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { prefixId } from '@zerospin/core/models/prefixId';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';

import { deliveryV1 } from './deliveryV1.ts';

export const workerIdentity = makeIdentity({ workerId: primitives.text() });

export const receiveEmailV1 = makeContract({
  definition: defineAggregateContract('receiveEmail'),
  version: 1,
  payload: { deliveryId: primitives.text(), workerId: workerIdentity.workerId },
  models: { delivery: { model: deliveryV1, fields: ['workerId'] } },
  operations: { deliver: deliveryV1.operations.create },
  program: Effect.fn('receiveEmail')(function* (props) {
    const { payload, operations } = props;
    yield* operations.deliver({
      resourceId: prefixId(deliveryV1, payload.deliveryId),
      attributes: { workerId: payload.workerId },
    });
  }),
});
