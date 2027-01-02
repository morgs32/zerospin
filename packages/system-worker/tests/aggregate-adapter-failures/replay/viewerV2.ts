import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { viewerV1 } from './viewerV1.ts';

export const viewerV2 = upgradeActor({
  from: viewerV1,
  exposedModels: null,
  contracts: { afterRefusal: null },
});
