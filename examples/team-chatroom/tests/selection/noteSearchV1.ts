import { makeService } from '@zerospin/sdk/server';

import { directorySearchV1 } from './directorySearchV1.ts';
import { noteV1 } from './noteV1.ts';

export const noteSearchV1 = makeService({
  definition: directorySearchV1.definition,
  version: 1,
  models: { note: noteV1 },
  subscriptions: directorySearchV1.subscriptions,
});
