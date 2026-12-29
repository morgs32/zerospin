import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';

import { reservationV1 as reservation } from '../models/reservationV1.ts';

import { operatorV1 as operator } from './operatorV1.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const auditorV1 = makeActor({
  definition: defineServiceActor({ name: 'auditor' }),
  version: 1,
  db: reservationQueries,
  exposedModels: { reservation },
  session: {},
  authentication: operator.authentication,
  contracts: {},
  selections: {
    reservation: reservationQueries.findMany(reservation),
  },
});
