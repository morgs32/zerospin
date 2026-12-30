import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { accountSystemActorV1 } from './accountSystemActorV1.ts';
import { failureActor } from './failureActorV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: { reservation: reservationV1 },
  actors: {
    system: accountSystemActorV1,
    viewer: viewerV1,
    failure: failureActor,
  },

  contracts: {
    dispatchWithContinuation:
      accountSystemActorV1.contracts.dispatchWithContinuation,
  },
  external: {},
});
