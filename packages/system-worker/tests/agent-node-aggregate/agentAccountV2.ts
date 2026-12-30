import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { probeAggregateReservationWorkV1 } from '../aggregate-adapter-failures/probeAggregateReservationWorkV1.ts';
import { requestProbeV1 } from '../aggregate-adapter-failures/requestProbeV1.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { agentAccountV1 } from '../declarations/aggregates/agentAccountV1.ts';
import { expireAggregateReservationV1 } from '../declarations/contracts/aggregate/expireAggregateReservationV1.ts';
import { receiveCommandExtensionV1 } from '../declarations/contracts/receiveCommandExtensionV1.ts';

export const agentAccountV2 = upgradeAggregate({
  version: 2,
  branchFrom: agentAccountV1,
  extensions: { receiveCommand: receiveCommandExtensionV1 },

  contracts: {
    requestProbe: requestProbeV1,

    expireAggregateReservation: expireAggregateReservationV1,
  },
  actors: {
    viewer: viewerV1,
  },

  external: {
    probeAggregateReservationWork: probeAggregateReservationWorkV1,
  },
});
