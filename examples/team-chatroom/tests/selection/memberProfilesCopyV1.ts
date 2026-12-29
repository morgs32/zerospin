import * as server from '@zerospin/sdk/server';

import { memberProfiles as memberProfilesV1 } from './memberProfilesV1.ts';

export const memberProfilesCopyV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'memberProfiles' }),
  version: 1,
  db: memberProfilesV1.db,
  selections: memberProfilesV1.selections,
  exposedModels: memberProfilesV1.exposedModels,
});
