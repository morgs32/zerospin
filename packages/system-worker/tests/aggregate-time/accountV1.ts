import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { clockObservationV1 } from '../command-evaluation-clock/clockObservationV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { observeTimeV1 } from './observeTimeV1.ts';
import { reservationManagerV1 } from './reservationManagerV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { clockObservation: clockObservationV1, reservation: reservationV1 },
  actors: {
    reservationManager: reservationManagerV1,
  },

  contracts: { observeTime: observeTimeV1 },
  external: {},
});
