import { upgradeService } from '@zerospin/core/service/make/makeService';

import { operatorV2 } from '../declarations/serviceActors/operatorV2.ts';

import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  actors: { operator: operatorV2, auditor: null },
});
