import * as sdk from '@zerospin/sdk';

export const address = sdk.defineModel({
  name: 'address',
  abbreviation: 'adr',
});
export const addressV1 = sdk.makeModel({
  definition: address,
  version: 1,
  attributes: {
    email: sdk.primitives.text(),
    userId: sdk.primitives.text({ nullable: true }),
    observedAt: sdk.primitives.integer({ nullable: true }),
  },
  indexes: [{ name: 'address_user', columns: ['userId'] }],
});

// An offer can reference this address before anyone verifies it.
export function addressId(email: string) {
  return sdk.prefixId(address, 'email:' + email.trim().toLowerCase());
}
