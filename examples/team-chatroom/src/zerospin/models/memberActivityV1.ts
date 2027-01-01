import * as sdk from '@zerospin/sdk';

export const memberActivityV1 = sdk.makeModel({
  definition: sdk.defineModel({ name: 'memberActivity', abbreviation: 'mact' }),
  version: 1,
  attributes: {
    position: sdk.primitives.integer(),
    commandName: sdk.primitives.text(),
    outcome: sdk.primitives.text(),
    visible: sdk.primitives.boolean(),
  },
  indexes: [],
});
