import { makeService } from '@zerospin/core/service/make/makeService';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import { recordReservationWorkV1 } from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { customerV1 } from './customerV1.ts';
import { operatorV1 } from './operatorV1.ts';

export const reservationsV1 = makeService({
  definition: reservationService,
  aggregateApiGrants: [
    {
      aggregateName: 'account',
      aggregateVersion: 1,
      methods: ['countReservations'],
    },
  ],
  version: 1,
  models: { reservation: reservationV1 },
  api: {
    countReservations: {
      input: Schema.Literals(['all', 'refused']),
      execute: (db, input) =>
        input === 'refused'
          ? Effect.fail('reservation-read-refused' as const)
          : db.findMany(reservationV1).pipe(
              Effect.map(rows => ({
                count: rows.length,
                fields: Object.keys(db).sort(),
              })),
            ),
    },
  },
  contracts: {
    createReservation: createReservationV1,
    performReservationWork: performReservationWorkV1,
  },
  actors: {
    operator: operatorV1,
    customer: customerV1,
  },

  external: { recordReservationWork: recordReservationWorkV1 },
});
