import { defineService } from '@zerospin/sdk';
import { makeService } from '@zerospin/sdk/server';

export const searchV1 = makeService({
  definition: defineService({ name: 'search' }),
  version: 1,
  models: {},
});
