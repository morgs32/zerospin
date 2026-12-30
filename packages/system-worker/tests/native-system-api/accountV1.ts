import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { accountSystemActorV1 } from './accountSystemActorV1.ts';
import { countReservationsV1 } from './countReservationsV1.ts';
import { holderV1 } from './holderV1.ts';
import { reservationCountV1 } from './reservationCountV1.ts';
import { viewerV1 } from './viewerV1.ts';

export const accountV1 = makeAggregate({
  definition: accountAggregate,
  version: 1,
  models: {
    agentReservation: agentReservationV1,
    reservationCount: reservationCountV1,
  },
  api: {
    accountSummary: {
      input: Schema.Void,
      execute: () => Effect.succeed('account'),
    },
    countReservations: {
      input: Schema.Literal('all'),
      execute: db =>
        db.findMany(agentReservationV1).pipe(
          Effect.map(rows => ({
            count: rows.length,
            fields: Object.keys(db).sort(),
          })),
        ),
    },
  },
  actors: {
    system: accountSystemActorV1,
    viewer: viewerV1,
    holder: holderV1,
  },

  contracts: {
    expireAggregateReservation:
      accountSystemActorV1.contracts.expireAggregateReservation,
    requestCount: accountSystemActorV1.contracts.requestCount,
  },
  external: { countReservations: countReservationsV1 },
});
