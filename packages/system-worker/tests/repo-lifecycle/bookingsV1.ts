import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';

import { bookingExtension } from './bookingExtension.ts';
import { bookV1 } from './bookV1.ts';

const bookingService = defineService({ name: 'bookings' });

export const bookingsV1 = makeServiceRelease(bookingService, {
  version: 1,
  models: {},
  system: { book: bookV1 },
  extensions: { book: bookingExtension(1) },
});
