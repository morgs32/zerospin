import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { modelRef } from '@zerospin/core/models/modelRef';

import { reservation } from '../declarations/models/reservationV1.ts';

export const reservationNoteV1 = makeModel({
  definition: defineModel({ name: 'reservationNote', abbreviation: 'rnt' }),
  version: 1,
  attributes: {
    reservationId: modelRef({
      model: reservation,
      relation: 'reservation',
      inverse: 'notes',
    }),
  },
  indexes: [],
});
