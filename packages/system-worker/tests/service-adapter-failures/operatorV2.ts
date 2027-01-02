import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';

import { independentReservationWorkV4 } from './independentReservationWorkV4.ts';

export const operatorV2 = upgradeActor({
  from: operatorV1,
  version: 2,
  exposedModels: null,
  contracts: {
    performReservationWork: independentReservationWorkV4,
    createReservation: null,
  },
});
