import { makeService } from '@zerospin/core/service/make/makeService';

import { domains } from './domainsV1.ts';
import { lookupUsernameWithMissingMethodV1 } from './lookupUsernameWithMissingMethodV1.ts';

export const domainsWithMissingMethodV1 = makeService({
  definition: domains,
  version: 1,
  models: {},
  external: { lookupUsername: lookupUsernameWithMissingMethodV1 },
});
