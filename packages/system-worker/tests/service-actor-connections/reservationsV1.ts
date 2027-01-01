import { makeService } from '@zerospin/core/service/make/makeService';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { capabilityViewerV1 } from '../declarations/serviceActors/capabilityViewerV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';
import { reservationNoteV1 } from '../service-queries/reservationNoteV1.ts';

import { authenticatedViewerV1 } from './authenticatedViewerV1.ts';
import { bookerV1 } from './bookerV1.ts';
import { employeeV1 } from './employeeV1.ts';
import { membershipViewerV1 } from './membershipViewerV1.ts';
import { probeObservationExtensionV1 } from './probeObservationExtensionV1.ts';
import { removeReservationV1 } from './removeReservationV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  models: { reservation: reservationV1, reservationNote: reservationNoteV1 },
  contracts: {
    createReservation: createReservationV1,
    removeReservation: removeReservationV1,
    performReservationWork: performReservationWorkV1,
  },
  actors: {
    booker: bookerV1,
    employee: employeeV1,

    capabilityViewer: capabilityViewerV1,
    authenticatedViewer: authenticatedViewerV1,
    membershipViewer: membershipViewerV1,
  },

  external: { recordReservationWork: recordReservationWorkV1 },
  extensions: { reviewProbeObservation: probeObservationExtensionV1 },
});
