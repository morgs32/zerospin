import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import * as Effect from 'effect/Effect';
import { vi } from 'vitest';

export const program = vi.fn(() => Effect.void);
export const update = makeContract({
  definition: defineAggregateContract('update'),
  version: 1,
  payload: {},
  program,
});
