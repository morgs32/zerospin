import { makeModel, primitives } from '@zerospin/sdk/browser';

import { asset } from './asset';

export const assetV1 = makeModel({
  definition: asset,
  version: 1,
  attributes: {
    ownerAggregateId: primitives.text(),
    objectKey: primitives.text({ unique: true }),
    contentType: primitives.text(),
    size: primitives.integer(),
    sha256: primitives.text(),
    ready: primitives.boolean(),
  },
  indexes: [],
});
