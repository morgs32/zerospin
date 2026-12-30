import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';

import { orderDestination, orderV1 } from './orderV1.ts';
import type { makeServiceFinishV1 } from './serviceFinishV1.ts';

export function makeServiceCheckoutV1(
  finish: ReturnType<typeof makeServiceFinishV1>,
) {
  return makeContract({
    definition: defineServiceContract('checkout'),
    version: 1,
    payload: {},
    operations: {
      submit: makeCommandOperation({
        destination: orderDestination,
        contract: orderV1,
        continuation: finish,
      }),
    },
    program: ({ operations }) => operations.submit({ payload: {} }),
  });
}
