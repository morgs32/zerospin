import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import * as Effect from 'effect/Effect';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { accountSystemActorV1 } from './accountSystemActorV1.ts';
import { bookerV1 } from './bookerV1.ts';
import { probeAggregateReservationWorkV1 } from './probeAggregateReservationWorkV1.ts';
import { recordAggregateProbeV1 } from './recordAggregateProbeV1.ts';
import { reserveV1 } from './reserveV1.ts';
import { retryAggregateProbeV1 } from './retryAggregateProbeV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { reservation: reservationV1 },
  actors: {
    system: accountSystemActorV1,
    viewer: viewerV1,
    booker: bookerV1,
  },
  extensions: {
    reserve: makeAggregateContractExtension(reserveV1, {
      models: {},
      operations: {},
      program: () => Effect.void,
    }),
  },

  external: { probeAggregateReservationWork: probeAggregateReservationWorkV1 },
  contracts: {
    recordAggregateProbe: recordAggregateProbeV1,
    retryAggregateProbe: retryAggregateProbeV1,
  },
});
