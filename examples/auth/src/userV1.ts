import * as sdk from '@zerospin/sdk';

export const user = sdk.defineModel({ name: 'user', abbreviation: 'usr' });

export const userV1 = sdk.makeModel({
  definition: user,
  version: 1,
  attributes: {
    email: sdk.primitives.text({ unique: true }),
    name: sdk.primitives.text(),
    image: sdk.primitives.text({ nullable: true }),
    emailVerified: sdk.primitives.boolean(),
  },
  indexes: [],
});
