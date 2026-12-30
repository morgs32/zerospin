import { upgradeActor } from '@zerospin/core/actor/upgradeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { accountV2 } from './accountV2.ts';
import { counter } from './counterV1.ts';
import { createCounter } from './createCounterV1.ts';

const counterQueries = makeQueryDbVersion({ models: { counter } });
export const accountSystemActorV3 = upgradeActor({
  from: accountV2.actors.system,
  version: 3,
  deprecated: {
    contracts: {
      reserveBatch: null,
      observeTime: accountV2.actors.system.contracts.observeTime,
    },
  },
  guards: { reserveBatch: null },
  db: counterQueries,
  selections: {
    reservation: null,
    counter: counterQueries.findMany(counter),
  },
  contracts: { createCounter },
});
