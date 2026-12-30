import { upgradeService } from '@zerospin/core/service/make/makeService';

import { readerV3 } from './readerV3.ts';
import { reservationsV2 } from './reservationsV2.ts';

export const reservationsV3 = upgradeService({
  rebuildFrom: reservationsV2,
  version: 3,
  actors: { reader: readerV3 },
  endSupport: ['reserve'],
});
