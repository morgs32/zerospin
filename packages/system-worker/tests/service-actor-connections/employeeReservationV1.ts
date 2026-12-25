import { makeLimitedModel } from '@zerospin/core/models/make/makeLimitedModel';

import { reservation } from '../declarations/models/reservationV1.ts';

export const employeeReservationV1 = makeLimitedModel({
  definition: reservation,
  version: 1,
  attributes: {},
  indexes: [],
});
