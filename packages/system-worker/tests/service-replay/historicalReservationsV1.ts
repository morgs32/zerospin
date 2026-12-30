import { makeService } from '@zerospin/core/service/make/makeService';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { operatorV1 } from '../declarations/serviceActors/operatorV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { employeePreferenceV1 } from './employeePreferenceV1.ts';
import { employeeV1 } from './employeeV1.ts';
import { preferencesExtensionV1 } from './preferencesV1.ts';

export const historicalReservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: {
    reservation: reservationV1,
    employeePreference: employeePreferenceV1,
  },
  extensions: { preferences: preferencesExtensionV1 },
  contracts: { createReservation: createReservationV1 },

  actors: {
    employee: employeeV1,
    operator: operatorV1,
  },
  external: { recordReservationWork: recordReservationWorkV1 },
});
