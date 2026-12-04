import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { completeLookupV1 } from './completeLookupV1.ts';
import { domains } from './domainsV1.ts';
import { lookupUsernameWithMissingMethodV1 } from './lookupUsernameWithMissingMethodV1.ts';

export const domainsWithMissingMethodV1 = makeServiceRelease(domains, {
  version: 1,
  models: {},
  contracts: { completeLookup: completeLookupV1 },
  external: { lookupUsername: lookupUsernameWithMissingMethodV1 },
});
