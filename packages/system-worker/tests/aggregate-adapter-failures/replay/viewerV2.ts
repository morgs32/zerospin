import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { viewerV1 } from './viewerV1.ts';

export const viewerV2 = upgradeActor({
  from: viewerV1,
  session: null,
  deprecated: { contracts: { afterRefusal: viewerV1.contracts.afterRefusal } },
});
