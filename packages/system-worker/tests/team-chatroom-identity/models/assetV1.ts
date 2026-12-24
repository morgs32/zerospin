import * as sdk from '@zerospin/sdk/browser';
export const assetV1 = sdk.makeModelVersion(
  sdk.defineModel({ name: 'asset', abbreviation: 'ast' }),
  {
    version: 1,
    attributes: { assetId: sdk.primitives.text() },
    indexes: [{ name: 'asset_id', columns: ['assetId'] }],
  },
);
