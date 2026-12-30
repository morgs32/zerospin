import { upgradeService } from '@zerospin/core/service/make/makeService';

import { observeTimeV2 } from './observeTimeV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  contracts: { observeTime: observeTimeV2 },
});
