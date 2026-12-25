import { makeLimitedModel } from '@zerospin/core/models/make/makeLimitedModel';

import { reservationV2 } from './reservationV2.ts';

export const visibleV2 = makeLimitedModel({
  definition: { name: 'reservation', abbreviation: 'rsv' },
  version: 2,
  attributes: { expiresAt: reservationV2.attributes.expiresAt },
  indexes: [],
});
