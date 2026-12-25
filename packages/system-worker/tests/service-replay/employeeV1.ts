import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';

import { preferencesV1 } from './preferencesV1.ts';

export const employeeV1 = makeActor({
  definition: defineServiceActor({ name: 'employee' }),
  version: 1,
  db: operatorV1.db,
  authentication: operatorV1.authentication,
  selections: {},
  contracts: { preferences: preferencesV1 },
});
