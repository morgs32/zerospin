import { makeContract } from '@zerospin/core/contracts/make/makeContract';

import { lineage } from './lineageV1.ts';
import { program } from './program.ts';

// Independent roots deliberately share a definition without an adapter edge.
export const lineageV2 = makeContract({
  definition: lineage,
  version: 2,
  payload: {},
  program,
});
