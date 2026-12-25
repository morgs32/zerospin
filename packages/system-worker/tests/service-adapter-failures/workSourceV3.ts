import { upgradeService } from '@zerospin/core/service/make/makeService';

import { workSourceV2 } from './workSourceV2.ts';
import { workSystemV3 } from './workSystemV3.ts';

export const workSourceV3 = upgradeService({
  rebuildFrom: workSourceV2,
  version: 3,
  actors: { system: workSystemV3 },
});
