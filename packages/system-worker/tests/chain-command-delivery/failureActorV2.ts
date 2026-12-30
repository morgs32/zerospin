import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { accountV1 } from './accountV1.ts';

export const failureActorV2 = upgradeActor({
  from: accountV1.actors.failure,
  session: null,
  contracts: { failActorCommand: null, dispatchWithContinuation: null },
});
