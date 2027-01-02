import { defineModel, makeModel, primitives } from '@zerospin/sdk';

const organizationDefinition = defineModel({
  name: 'organization',
  abbreviation: 'org',
});
export const organization = makeModel({
  definition: organizationDefinition,
  version: 1,
  attributes: { name: primitives.text() },
  indexes: [],
});
