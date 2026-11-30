import * as sdk from '@zerospin/sdk/browser';

export const fileReferenceV1 = sdk.makeModelVersion(
  sdk.defineModel({ name: 'fileReference', abbreviation: 'tfr' }),
  { version: 1, attributes: { assetId: sdk.primitives.text() }, indexes: [] },
);
