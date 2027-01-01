import { makeService } from '@zerospin/core/service/make/makeService';
import * as Schema from 'effect/Schema';

import { externalProbeLayer } from '../../../../../tests/support/controlledExternalProbe.ts';

import { createReservationV1 } from './createReservationV1.ts';
import { probeReservationWorkV1 } from './probeReservationWorkV1.ts';
import { requestReservationUsernameV1 } from './requestReservationUsernameV1.ts';
import { reservationService } from './reservationService.ts';
import { reservationV1 } from './reservationV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  version: 1,
  layer: externalProbeLayer(1),
  models: { reservation: reservationV1 },
  contracts: {
    createReservation: createReservationV1,
    requestReservationUsername: requestReservationUsernameV1,
  },
  api: {
    readReservation: {
      input: Schema.Struct({
        id: Schema.TemplateLiteral(['rsv_', Schema.String]),
      }),
      execute: (db, { id }) =>
        db.findFirst(reservationV1, { where: { id: { eq: id } } }),
    },
  },
  external: { probeReservationWork: probeReservationWorkV1 },
});
