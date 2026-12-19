import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { primitives } from '@zerospin/shapes';

export const membershipV1 = makeModelVersion(
  defineModel({ name: 'membership', abbreviation: 'mem' }),
  {
    version: 1,
    attributes: {
      mailboxId: primitives.text(),
      userId: primitives.text(),
      grantedAt: primitives.date({ nullable: true }),
    },
    indexes: [],
  },
);
