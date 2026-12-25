import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { requestProbeV1 } from '../aggregate-adapter-failures/requestProbeV1.ts';
import { agentAccountV1 } from '../declarations/aggregates/agentAccountV1.ts';
import { expireAggregateReservationV1 } from '../declarations/contracts/aggregate/expireAggregateReservationV1.ts';

export const agentAccountSystemActorV2 = upgradeActor({
  from: agentAccountV1.actors.system,
  version: 2,
  contracts: {
    requestProbe: requestProbeV1,

    expireAggregateReservation: expireAggregateReservationV1,
  },
});
