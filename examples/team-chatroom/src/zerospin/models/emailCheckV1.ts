import * as sdk from '@zerospin/sdk';

export const emailCheckV1 = sdk.makeModel({
  definition: sdk.defineModel({ name: 'emailCheck', abbreviation: 'ech' }),
  version: 1,
  attributes: {
    userId: sdk.primitives.text(),
    revision: sdk.primitives.integer(),
    status: sdk.primitives.enum({ values: ['pending', 'ready', 'failed'] }),
  },
  indexes: [],
});
