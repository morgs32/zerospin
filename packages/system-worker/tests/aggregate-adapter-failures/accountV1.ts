import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { primitives } from '@zerospin/shapes';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';

import {
  probeAggregateReservationWorkDefinitionV1,
  probeAggregateReservationWorkV1,
  recordAggregateProbe,
  retryAggregateProbe,
} from './probeAggregateReservationWorkV1.ts';

export const accountV1 = makeAggregateRelease(accountAggregate, {
  version: 1,
  models: {},
  actors: { viewer: viewerV1 },
  system: {
    requestProbe: makeAggregateContractRelease(
      defineAggregateContract('requestProbe'),
      {
        version: 1,
        payload: { reservationId: primitives.id({ abbreviation: 'rsv' }) },
        operations: {
          probe: probeAggregateReservationWorkDefinitionV1.externalOperation,
        },
        program: ({ payload, operations }) => operations.probe({ payload }),
      },
    ),
  },
  external: { probeAggregateReservationWork: probeAggregateReservationWorkV1 },
  contracts: { recordAggregateProbe, retryAggregateProbe },
});
