import { upgradeService } from '@zerospin/core/service/make/makeService';

import { hostingV2 } from './hostingV2.ts';

export const hostingV3 = upgradeService({
  rebuildFrom: hostingV2,
  version: 3,
  extensions: { transfer: null },
});
