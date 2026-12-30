import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { receiveCommandV1 } from '../declarations/contracts/receiveCommandV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { dispatchWithContinuation } from './dispatchAggregateWithContinuationV1.ts';
import { dispatchAggregateWorkV1 } from './dispatchAggregateWorkV1.ts';
import { failureActor } from './failureActorV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { reservation: reservationV1 },
  actors: {
    viewer: viewerV1,
    failure: failureActor,
  },

  contracts: {
    dispatchWork: dispatchAggregateWorkV1,
    dispatchWithContinuation,
    receiveCommand: receiveCommandV1,
  },
  external: {},
});
