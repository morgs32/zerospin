import { defineModel, makeModel, primitives } from '@zerospin/sdk';

const invitationDefinition = defineModel({
  name: 'invitation',
  abbreviation: 'inv',
});
export const invitation = makeModel({
  definition: invitationDefinition,
  version: 1,
  attributes: { userId: primitives.text() },
  indexes: [],
});
