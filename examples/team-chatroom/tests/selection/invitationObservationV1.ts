import * as sdk from '@zerospin/sdk';

export const invitationObservation = sdk.defineModel({
  name: 'invitationObservation',
  abbreviation: 'ivo',
});
export const invitationObservationV1 = sdk.makeModel({
  definition: invitationObservation,
  version: 1,
  attributes: {
    invitationId: sdk.primitives.text(),
    status: sdk.primitives.text(),
  },
  indexes: [],
});
