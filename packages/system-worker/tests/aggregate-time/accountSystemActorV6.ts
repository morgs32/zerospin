import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { accountV5 } from './accountV5.ts';
import { observeCodec } from './observeCodecV1.ts';

export const accountSystemActorV6 = upgradeActor({
  from: accountV5.actors.system,
  version: 6,
  contracts: { observeCodec },
});
