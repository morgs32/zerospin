import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { operatorV2 } from './operatorV2.ts';
export const operatorV3 = upgradeActor({
  from: operatorV2,
  version: 3,
  session: { exposedModels: { reservation: null } },
  selections: { reservation: null },
  deprecated: {
    contracts: { performReservationWork: null, createReservation: null },
  },
});
