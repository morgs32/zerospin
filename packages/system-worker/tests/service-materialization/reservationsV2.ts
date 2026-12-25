import { upgradeService } from '@zerospin/core/service/make/makeService';

import { readerV2 } from './readerV2.ts';
import { reservations } from './reservationsV1.ts';

export const reservationsV2 = upgradeService({
  rebuildFrom: reservations,
  version: 2,
  actors: { reader: readerV2 },
});
