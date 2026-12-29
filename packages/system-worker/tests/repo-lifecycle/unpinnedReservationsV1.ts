import { makeService } from '@zerospin/core/service/make/makeService';

import { reservations } from '../service-materialization/reservationsV1.ts';

import { unpinnedReaderV1 } from './unpinnedReaderV1.ts';

export const unpinnedReservationsV1 = makeService({
  definition: reservations.definition,
  version: 1,
  models: reservations.models,
  actors: { reader: unpinnedReaderV1 },
});
