import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { deterministicComputerMove } from './chooseComputerMove';
import {
  applyComputerMove,
  playExternalOMove,
} from './contracts/playExternalOMoveV1';
import { game } from './gameV1';
import { human } from './humanActorV1';

export const aggregateRelease = makeAggregate({
  definition: defineAggregate({ name: 'game' }),
  version: 1,
  layer: deterministicComputerMove,
  models: { game },
  external: { playExternalOMove },
  contracts: { applyComputerMove },
  actors: { human },
});
