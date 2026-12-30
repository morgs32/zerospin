import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { defineService } from '@zerospin/core/service/defineService';

export const orderDestination = {
  service: defineService({ name: 'orders' }),
  version: 1,
} as const;

export const orderV1 = makeContract({
  definition: defineServiceContract('order'),
  version: 1,
  payload: {},
});
