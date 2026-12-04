import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineAggregateExternalContract } from '@zerospin/core/contracts/defineAggregateExternalContract';
import { findMany } from '@zerospin/core/contracts/findMany';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeAggregateExternalContractRelease } from '@zerospin/core/contracts/make/makeAggregateExternalContractRelease';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { changeAggregateReservationV1 } from '../declarations/contracts/aggregate/changeAggregateReservationV1.ts';
import { expireAggregateReservationV1 } from '../declarations/contracts/aggregate/expireAggregateReservationV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';

import { reservationsV1 } from './reservationsV1.ts';
import { viewerV1 } from './viewerV1.ts';

const completeCount = makeAggregateContractRelease(
  defineAggregateContract('completeCount'),
  { version: 1, payload: { count: primitives.integer() } },
);
const countDefinition = defineAggregateExternalContract({
  name: 'countReservations',
  version: 1,
  payload: {},
  response: Schema.Number,
});
const requestCount = makeAggregateContractRelease(
  defineAggregateContract('requestCount'),
  {
    version: 1,
    payload: {},
    operations: { countReservations: countDefinition.externalOperation },
    program: ({ operations }) => operations.countReservations({ payload: {} }),
  },
);
const countReservations = makeAggregateExternalContractRelease(
  countDefinition,
  {
    serviceApis: {
      reservations: { release: reservationsV1, methods: ['countReservations'] },
    },
    request: ({ serviceApis }) =>
      serviceApis.reservations
        .countReservations('all')
        .pipe(Effect.map(result => result.count)),
    onSuccess: {
      contract: completeCount,
      payload: ({ response }) => ({ count: response }),
    },
    onFailure: { contract: completeCount, payload: () => ({ count: -1 }) },
  },
);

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
    requestCount,
    changeAggregateReservation: changeAggregateReservationV1,
    expireAggregateReservation: expireAggregateReservationV1,
  },
  contracts: { completeCount },
  external: { countReservations },
});
