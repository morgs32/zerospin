import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { completeLookupV1 } from './completeLookupV1.ts';
import { lookupUsernameV1 } from './lookupUsernameV1.ts';

export const domains = defineService({ name: 'domains' });
export const domainsV1 = makeServiceRelease(domains, {
  version: 1,
  models: {},
  contracts: { completeLookup: completeLookupV1 },
  external: { lookupUsername: lookupUsernameV1 },
});
