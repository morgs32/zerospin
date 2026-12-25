import { upgradeService } from '@zerospin/core/service/make/makeService';

import { readerV2 } from './readerV2.ts';
import { reservations } from './reservationsV1.ts';

export const reservationsV4 = upgradeService({
  branchFrom: reservations,
  version: 4,
  actors: { reader: readerV2 },
});
