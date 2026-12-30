import * as server from '@zerospin/sdk/server';

import { directory as directoryV1 } from './directoryV1.ts';

export const directoryCopyV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'directory' }),
  version: 1,
  subscribable: true,
  db: directoryV1.db,
  selections: directoryV1.selections,
  exposedModels: directoryV1.exposedModels,
});
