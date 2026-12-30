import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const mailboxMessageV1 = makeModel({
  definition: defineModel({ name: 'mailboxMessage', abbreviation: 'msg' }),
  version: 1,
  attributes: { archived: primitives.boolean() },
  indexes: [],
});
