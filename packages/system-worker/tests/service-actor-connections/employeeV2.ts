import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { employeeV1 } from './employeeV1.ts';

export const employeeV2 = upgradeActor({
  from: employeeV1,
  db: makeQueryDbVersion({ models: { reservation: reservationV1 } }),
  selections: { reservation: null, reservationNote: null },
  exposedModels: null,
  contracts: { reviewProbeObservation: null },
});
