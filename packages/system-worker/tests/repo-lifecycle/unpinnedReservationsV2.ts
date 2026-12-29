import { upgradeService } from '@zerospin/core/service/make/makeService';

import { unpinnedReaderV2 } from './unpinnedReaderV2.ts';
import { unpinnedReservationsV1 } from './unpinnedReservationsV1.ts';

export const unpinnedReservationsV2 = upgradeService({
  rebuildFrom: unpinnedReservationsV1,
  version: 2,
  actors: { reader: unpinnedReaderV2 },
});
