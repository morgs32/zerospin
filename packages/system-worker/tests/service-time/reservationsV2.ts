import { upgradeService } from '@zerospin/core/service/make/makeService';

import { reservationsSystemActorV2 } from './reservationsSystemActorV2.ts';
import { reservationsV1 } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  version: 2,
  rebuildFrom: reservationsV1,
  actors: {
    system: reservationsSystemActorV2,
  },
});
