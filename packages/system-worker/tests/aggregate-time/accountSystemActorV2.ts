import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { accountV1 } from './accountV1.ts';
import { observeTimeV2 } from './observeTimeV2.ts';

export const accountSystemActorV2 = upgradeActor({
  from: accountV1.actors.system,
  version: 2,
  contracts: { observeTime: observeTimeV2, reserveBatch: null },
});
