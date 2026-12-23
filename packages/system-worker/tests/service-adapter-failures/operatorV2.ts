import { makeServiceActorRelease } from '@zerospin/core/serviceActor/make/makeServiceActorRelease';

import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';

export const operatorV2 = makeServiceActorRelease(
  { name: 'operator' },
  {
    version: 2,
    db: operatorV1.db,
    authentication: operatorV1.authentication,
    exposedModels: {},
    selections: {},
    contracts: {},
  },
);
