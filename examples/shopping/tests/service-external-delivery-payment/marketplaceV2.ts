import { upgradeService } from '@zerospin/sdk/server';

import { marketplaceV1 } from './marketplaceV1.ts';

export const marketplaceV2 = upgradeService({
  version: 2,
  rebuildFrom: marketplaceV1,
});
