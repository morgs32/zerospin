import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { reserveV1 } from './reserveV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });
export const bookerV1 = makeAggregateActorRelease(
  { name: 'booker' },
  {
    version: 1,
    db,
    authentication: viewerV1.authentication,
    exposedModels: { reservation: reservationV1 },
    selections: { reservation: db.findMany(reservationV1) },
    contracts: { reserve: reserveV1 },
  },
);
