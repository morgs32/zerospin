import { makeService } from '@zerospin/core/service/make/makeService';

import { authorV1 } from './authorV1.ts';

export const auditV1 = makeService({
  definition: { name: 'audit' },
  version: 1,
  models: {},
  actors: { author: authorV1 },
});
