import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { failureActorV2 } from './failureActorV2.ts';

export const failureActorV3 = upgradeActor({
  from: failureActorV2,
  version: 3,
  deprecated: { contracts: { dispatchWithContinuation: null } },
});
