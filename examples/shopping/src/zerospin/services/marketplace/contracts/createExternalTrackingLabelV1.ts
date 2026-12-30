/* oxlint-disable react-hooks/rules-of-hooks -- Effect Context service use is not a React hook. */
import * as server from '@zerospin/sdk/server';

import { ShoppingProviders } from '../../../ShoppingProviders';

import { applyTrackingLabelV1 } from './applyTrackingLabelV1';
import { createExternalTrackingLabelDefinitionV1 } from './createExternalTrackingLabelDefinitionV1';

export const createExternalTrackingLabelV1 = server.makeExternalContract({
  definition: createExternalTrackingLabelDefinitionV1,
  request: ({ payload: { key } }) =>
    ShoppingProviders.use(provider => provider.createLabel({ key })),
  continuation: applyTrackingLabelV1,
});
