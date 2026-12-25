import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';

import { completeLookupV1 } from './completeLookupV1.ts';
import { lookupUsernameV1 } from './lookupUsernameV1.ts';

export const domains = defineService({ name: 'domains' });
export const domainsV1 = makeService({
  definition: domains,
  version: 1,
  models: {},
  contracts: { completeLookup: completeLookupV1 },
  external: { lookupUsername: lookupUsernameV1 },
});
