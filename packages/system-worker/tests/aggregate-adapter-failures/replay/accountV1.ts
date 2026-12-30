import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { systemActorV1 } from './systemActorV1.ts';
import { viewerV1 } from './viewerV1.ts';

export const accountV1 = makeAggregate({
  definition: { name: 'account' },
  version: 1,
  models: {},
  actors: { system: systemActorV1, viewer: viewerV1 },
  contracts: { missingHere: systemActorV1.contracts.missingHere },
});
