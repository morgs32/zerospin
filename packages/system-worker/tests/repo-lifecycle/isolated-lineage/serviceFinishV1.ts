import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContinuation } from '@zerospin/core/contracts/make/makeContinuation';
import * as Effect from 'effect/Effect';

import { orderV1 } from './orderV1.ts';

export function makeServiceFinishV1() {
  return makeContinuation({
    definition: defineServiceContract('finish'),
    version: 1,
    continues: orderV1,
    models: {},
    operations: {},
    program: () => Effect.void,
  });
}
