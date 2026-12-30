import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const paymentResource = defineModel({
  name: 'payment',
  abbreviation: 'pay',
});
export const payment = makeModel({
  definition: paymentResource,
  version: 1,
  attributes: { decision: primitives.text(), commandId: primitives.text() },
  indexes: [],
});
