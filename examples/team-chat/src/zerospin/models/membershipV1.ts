import * as sdk from '@zerospin/sdk/browser';

export const membershipV1 = sdk.makeModelVersion(
  sdk.defineModel({ name: 'membership', abbreviation: 'mem' }),
  { version: 1, attributes: { userId: sdk.primitives.text() }, indexes: [] },
);
