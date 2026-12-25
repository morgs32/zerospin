import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { accountV1 } from './accountV1.ts';

export const accountSystemActorV2 = upgradeActor({
  from: accountV1.actors.system,
  version: 2,
  deprecated: {
    contracts: {
      dispatchWithContinuation:
        accountV1.actors.system.contracts.dispatchWithContinuation,
    },
  },
});
