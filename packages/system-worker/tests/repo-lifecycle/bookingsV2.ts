import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { bookingExtension } from './bookingExtension.ts';
import { bookingsV1 } from './bookingsV1.ts';
import { bookV1 } from './bookV1.ts';

export const bookingsV2 = makeServiceRelease(bookingsV1.definition, {
  version: 2,
  rebuildFrom: bookingsV1,
  models: {},
  system: { book: bookV1 },
  extensions: { book: bookingExtension(2) },
});
