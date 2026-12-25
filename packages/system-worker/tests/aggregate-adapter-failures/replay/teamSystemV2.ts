import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { sendMessageV2 } from './sendMessageV2.ts';
import { teamSystemV1 } from './teamSystemV1.ts';

export const teamSystemV2 = upgradeActor({
  from: teamSystemV1,
  contracts: { sendMessage: sendMessageV2 },
});
