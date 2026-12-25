import { defineService } from '@zerospin/core/service/defineService';
import { makeService } from '@zerospin/core/service/make/makeService';

import { bookingExtension } from './bookingExtension.ts';
import { bookingsSystemActorV1 } from './bookingsSystemActorV1.ts';

const bookingService = defineService({ name: 'bookings' });

export const bookingsV1 = makeService({
  definition: bookingService,
  version: 1,
  models: {},
  actors: {
    system: bookingsSystemActorV1,
  },
  extensions: { book: bookingExtension(1) },
});
