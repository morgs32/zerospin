import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { accountV1 } from './accountV1.ts';

export const viewerV2 = upgradeActor({
  from: accountV1.actors.viewer,
  session: null,
  deprecated: { contracts: accountV1.actors.viewer.contracts },
});
