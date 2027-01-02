import {
  defineModel,
  makeLimitedModel,
  makeModel,
  primitives,
} from '@zerospin/sdk';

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

const membershipDefinition = defineModel({
  name: 'membership',
  abbreviation: 'mem',
});
const directoryFields = {
  organizationId: primitives.text(),
  userId: primitives.text(),
};
export const membership = makeModel({
  definition: membershipDefinition,
  version: 1,
  attributes: { ...directoryFields, internalNote: primitives.text() },
  indexes: [],
});
export const directoryMembership = makeLimitedModel({
  definition: membershipDefinition,
  version: 1,
  attributes: directoryFields,
  indexes: [],
});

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
