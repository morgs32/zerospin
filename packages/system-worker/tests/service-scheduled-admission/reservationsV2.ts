import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  branchFrom: reservationsV1,
});
