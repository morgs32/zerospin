import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import * as Effect from 'effect/Effect';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { receiveCommandExtensionV1 } from '../declarations/contracts/receiveCommandExtensionV1.ts';
import { receivedCommandV1 } from '../declarations/models/receivedCommandV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { bookerV1 } from './bookerV1.ts';
import { probeAggregateReservationWorkV1 } from './probeAggregateReservationWorkV1.ts';
import { probe } from './probeV1.ts';
import { replayProbeV1 } from './replay/replayProbeV1.ts';
import { requestProbeV1 } from './requestProbeV1.ts';
import { reserveV1 } from './reserveV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: {
    reservation: reservationV1,
    probe,
    receivedCommand: receivedCommandV1,
    replayProbe: replayProbeV1,
  },
  actors: {
    viewer: viewerV1,
    booker: bookerV1,
  },
  extensions: {
    receiveCommand: receiveCommandExtensionV1,
    reserve: makeAggregateContractExtension(reserveV1, {
      models: {},
      operations: {},
      program: () => Effect.void,
    }),
  },

  contracts: { requestProbe: requestProbeV1 },
  external: { probeAggregateReservationWork: probeAggregateReservationWorkV1 },
});
