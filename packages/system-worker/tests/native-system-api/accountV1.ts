import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { findMany } from '@zerospin/core/contracts/findMany';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { changeAggregateReservationV1 } from '../declarations/contracts/aggregate/changeAggregateReservationV1.ts';
import { expireAggregateReservationV1 } from '../declarations/contracts/aggregate/expireAggregateReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { completeCountV1 } from './completeCountV1.ts';
import { countReservationsV1 } from './countReservationsV1.ts';
import { requestCountV1 } from './requestCountV1.ts';
import { viewerV1 } from './viewerV1.ts';

export const accountV1 = makeAggregateRelease(accountAggregate, {
  version: 1,
  models: { agentReservation: agentReservationV1 },
  api: {
    accountSummary: {
      input: Schema.Void,
      execute: () => Effect.succeed('account'),
    },
    countReservations: {
      input: Schema.Literal('all'),
      execute: db =>
        findMany({ db, model: db.models.agentReservation }).pipe(
          Effect.map(rows => ({
            count: rows.length,
            fields: Object.keys(db).sort(),
          })),
        ),
    },
  },
  actors: { viewer: viewerV1 },
  system: {
    requestCount: requestCountV1,
    changeAggregateReservation: changeAggregateReservationV1,
    expireAggregateReservation: expireAggregateReservationV1,
  },
  contracts: { completeCount: completeCountV1 },
  external: { countReservations: countReservationsV1 },
});
