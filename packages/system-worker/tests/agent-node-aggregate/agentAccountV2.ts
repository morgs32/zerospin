import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import {
  probeAggregateReservationWorkV1,
  recordAggregateProbe,
} from '../aggregate-adapter-failures/probeAggregateReservationWorkV1.ts';
import { requestProbeV1 } from '../aggregate-adapter-failures/requestProbeV1.ts';
import { retryAggregateProbeV1 } from '../aggregate-adapter-failures/retryAggregateProbeV1.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { agentAccountV1 } from '../declarations/aggregates/agentAccountV1.ts';
import { expireAggregateReservationV1 } from '../declarations/contracts/aggregate/expireAggregateReservationV1.ts';

export const agentAccountV2 = upgradeAggregate({
  version: 2,
  branchFrom: agentAccountV1,

  actors: { viewer: viewerV1 },
  system: {
    requestProbe: requestProbeV1,

    expireAggregateReservation: expireAggregateReservationV1,
  },
  external: {
    probeAggregateReservationWork: probeAggregateReservationWorkV1,
  },
  contracts: {
    recordAggregateProbe,
    retryAggregateProbe: retryAggregateProbeV1,
  },
});
