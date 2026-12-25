import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';

import { bookingExtension } from './bookingExtension.ts';
import { bookV1 } from './bookV1.ts';

const bookingService = defineService({ name: 'bookings' });

export const bookingsV1 = makeService({
  definition: bookingService,
  version: 1,
  models: {},
  system: { book: bookV1 },
  extensions: { book: bookingExtension(1) },
});
