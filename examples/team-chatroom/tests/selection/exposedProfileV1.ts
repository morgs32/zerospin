import * as sdk from '@zerospin/sdk';

import { definition, profile } from './profileV1.ts';

export const exposed = sdk.makeLimitedModel({
  definition,
  version: 1,
  indexes: [],
  attributes: { username: profile.attributes.username },
});
