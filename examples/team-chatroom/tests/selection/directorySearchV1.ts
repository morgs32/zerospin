import { defineService } from '@zerospin/sdk';
import { makeService } from '@zerospin/sdk/server';

import { membership, teamInvitation } from './directoryImports.ts';

export const directorySearchV1 = makeService({
  definition: defineService({ name: 'search' }),
  version: 1,
  models: {},
  imports: { membership, teamInvitation },
});
