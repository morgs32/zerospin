import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const mailboxModelV1 = makeModel({
  definition: defineModel({ name: 'mailbox', abbreviation: 'box' }),
  version: 1,
  attributes: {
    organizationId: primitives.text(),
    messages: primitives.json({ schema: Schema.Array(Schema.String) }),
  },
  indexes: [],
});
