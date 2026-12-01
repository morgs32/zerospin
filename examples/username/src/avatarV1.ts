import * as sdk from '@zerospin/sdk/browser';

import { asset } from './assets/asset';

export const avatarV1 = sdk.makeModelVersion(
  sdk.defineModel({ name: 'avatar', abbreviation: 'avt' }),
  {
    version: 1,
    attributes: { assetId: sdk.modelId({ model: asset }) },
    indexes: [],
  },
);
export const avatarId = sdk.prefixId(avatarV1, 'current');
