import * as server from '@zerospin/sdk/server';

import { memberProfilePublisherV1 } from './memberProfilePublisherV1.ts';

export const memberProfilePublisherCopyV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'memberProfilePublisher' }),
  version: 1,
  subscribable: true,
  db: memberProfilePublisherV1.db,
  selections: memberProfilePublisherV1.selections,
  exposedModels: memberProfilePublisherV1.exposedModels,
});
