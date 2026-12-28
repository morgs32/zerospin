import { makeQueryDbVersion } from '@zerospin/sdk';
import { defineAggregateActor, makeActor } from '@zerospin/sdk/server';

import { receiveCommandV1 } from '../../declarations/contracts/receiveCommandV1.ts';

export const organizationSystemV2 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 2,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: { receiveCommand: receiveCommandV1 },
});
