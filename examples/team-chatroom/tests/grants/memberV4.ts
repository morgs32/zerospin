import { upgradeActor } from '@zerospin/sdk/server';

import { memberV3 } from './memberV3.ts';

export const memberV4 = upgradeActor({
  from: memberV3,
  deprecated: { contracts: { sendMessage: null } },
});
