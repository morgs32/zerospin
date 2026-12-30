import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { receiveCommandExtensionV1 } from '../declarations/contracts/receiveCommandExtensionV1.ts';
import { receiveCommandV1 } from '../declarations/contracts/receiveCommandV1.ts';
import { receivedCommandV1 } from '../declarations/models/receivedCommandV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { actorNoteExtensionV1 } from './actorNoteExtensionV1.ts';
import { actorNoteV1 } from './actorNoteV1.ts';
import { dispatchWithContinuation } from './dispatchAggregateWithContinuationV1.ts';
import { dispatchAggregateWorkV1 } from './dispatchAggregateWorkV1.ts';
import { failureActor } from './failureActorV1.ts';
import { holdReservationV1 } from './holdReservationV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: {
    actorNote: actorNoteV1,
    receivedCommand: receivedCommandV1,
    reservation: reservationV1,
  },
  actors: {
    viewer: viewerV1,
    failure: failureActor,
  },

  contracts: {
    dispatchWork: dispatchAggregateWorkV1,
    dispatchWithContinuation,
    holdReservation: holdReservationV1,
    receiveCommand: receiveCommandV1,
  },
  extensions: {
    receiveCommand: receiveCommandExtensionV1,
    recordActorNote: actorNoteExtensionV1,
  },
  external: {},
});
