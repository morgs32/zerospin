import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';

export const operatorV2 = upgradeActor({
  from: operatorV1,
  version: 2,
  deprecated: {
    contracts: {
      performReservationWork: operatorV1.contracts.performReservationWork,
      createReservation: operatorV1.contracts.createReservation,
    },
  },
});
