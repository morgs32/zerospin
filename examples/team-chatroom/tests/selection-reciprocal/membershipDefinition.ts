import { defineModel, primitives } from '@zerospin/sdk';

export const membershipDefinition = defineModel({
  name: 'membership',
  abbreviation: 'mem',
});
export const directoryFields = {
  organizationId: primitives.text(),
  userId: primitives.text(),
};
