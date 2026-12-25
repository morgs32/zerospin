import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { probeAggregateReservationWorkV1 } from '../aggregate-adapter-failures/probeAggregateReservationWorkV1.ts';
import { recordAggregateProbeV1 } from '../aggregate-adapter-failures/recordAggregateProbeV1.ts';
import { retryAggregateProbeV1 } from '../aggregate-adapter-failures/retryAggregateProbeV1.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { agentAccountV1 } from '../declarations/aggregates/agentAccountV1.ts';

import { agentAccountSystemActorV2 } from './agentAccountSystemActorV2.ts';

export const agentAccountV2 = upgradeAggregate({
  version: 2,
  branchFrom: agentAccountV1,

  actors: {
    system: agentAccountSystemActorV2,
    viewer: viewerV1,
  },

  external: {
    probeAggregateReservationWork: probeAggregateReservationWorkV1,
  },
  contracts: {
    recordAggregateProbe: recordAggregateProbeV1,
    retryAggregateProbe: retryAggregateProbeV1,
  },
});
