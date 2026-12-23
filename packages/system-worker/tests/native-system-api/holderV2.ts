import { updateAggregateActorRelease } from '@zerospin/core/aggregateActor/updateAggregateActorRelease';

import { receiveCommandV1 } from '../declarations/contracts/receiveCommandV1.ts';

import { holderV1 } from './holderV1.ts';

export const holderV2 = updateAggregateActorRelease(holderV1, {
  version: 2,
  contracts: { receiveCommand: receiveCommandV1 },
});
