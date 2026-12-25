import { upgradeService } from '@zerospin/core/service/make/makeService';

import { bookingExtension } from './bookingExtension.ts';
import { bookingsV1 } from './bookingsV1.ts';

export const bookingsV2 = upgradeService({
  version: 2,
  rebuildFrom: bookingsV1,
  extensions: { book: bookingExtension(2) },
});
