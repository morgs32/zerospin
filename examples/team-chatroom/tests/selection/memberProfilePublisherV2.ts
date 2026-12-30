import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { uniqueProfileV1 } from './uniqueProfileV1.ts';

const db = sdk.makeQueryDbVersion({ models: { profile: uniqueProfileV1 } });
export const memberProfilePublisherV2 = server.makeActor({
  definition: server.defineServiceActor({ name: 'memberProfilePublisher' }),
  version: 2,
  db,
  exposedModels: db.models,
  selections: { profile: db.findMany(uniqueProfileV1) },
});
