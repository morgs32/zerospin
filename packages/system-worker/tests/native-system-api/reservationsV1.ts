import { findMany } from '@zerospin/core/contracts/findMany';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { performReservationWorkV1 } from '../declarations/contracts/performReservationWorkV1.ts';
import {
  recordReservationObservation,
  recordReservationWorkV1,
} from '../declarations/contracts/recordReservationWorkV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { reservationService } from '../declarations/services/reservationService.ts';

import { operatorV1 } from './operatorV1.ts';

export const reservationsV1 = makeServiceRelease(reservationService, {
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
      input: Schema.Literal('all'),
      execute: db =>
        findMany({ db, model: db.models.reservation }).pipe(
          Effect.map(rows => ({
            count: rows.length,
            fields: Object.keys(db).sort(),
          })),
        ),
    },
  },
  actors: { operator: operatorV1 },
  system: {
    createReservation: createReservationV1,
    performReservationWork: performReservationWorkV1,
  },
  contracts: { recordReservationObservation },
  external: { recordReservationWork: recordReservationWorkV1 },
});
