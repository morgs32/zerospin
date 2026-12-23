import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const mailboxModelV1 = makeModelVersion(
  defineModel({ name: 'mailbox', abbreviation: 'box' }),
  {
    version: 1,
    attributes: {
      organizationId: primitives.text(),
      messages: primitives.json({ schema: Schema.Array(Schema.String) }),
    },
    indexes: [],
  },
);
