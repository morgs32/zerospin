import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { accountV2 } from './accountV2.ts';

export const accountSystemActorV7 = upgradeActor({
  from: accountV2.actors.system,
  version: 7,
  deprecated: {
    contracts: {
      reserveBatch: null,
      observeTime: accountV2.actors.system.contracts.observeTime,
    },
  },
  guards: { reserveBatch: null },
});
