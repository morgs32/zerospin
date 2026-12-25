import { upgradeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

import { reservationV1 } from '../../declarations/models/reservationV1.ts';

export const reservationV2 = upgradeModel({
  from: reservationV1,
  version: 2,
  attributes: { secret: primitives.text() },
});
