import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { viewerV2 } from './viewerV2.ts';

export const viewerV3 = upgradeActor({
  from: viewerV2,
  deprecated: { contracts: { afterRefusal: null } },
});
