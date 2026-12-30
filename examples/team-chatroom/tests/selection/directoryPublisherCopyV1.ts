import * as server from '@zerospin/sdk/server';

import { directoryPublisherV1 } from './directoryPublisherV1.ts';

export const directoryPublisherCopyV1 = server.makeActor({
  definition: server.defineAggregateActor({ name: 'directoryPublisher' }),
  version: 1,
  subscribable: true,
  db: directoryPublisherV1.db,
  selections: directoryPublisherV1.selections,
  exposedModels: directoryPublisherV1.exposedModels,
});
