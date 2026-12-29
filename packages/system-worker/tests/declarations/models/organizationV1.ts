import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { primitives } from '@zerospin/shapes';

export const organization = defineModel({
  name: 'organization',
  abbreviation: 'org',
});
export const organizationV1 = makeModel({
  definition: organization,
  version: 1,
  attributes: { admin: primitives.text(), accepts: primitives.boolean() },
  indexes: [],
});
