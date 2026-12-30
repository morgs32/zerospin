/* oxlint-disable react-hooks/rules-of-hooks -- Effect Context service use is not a React hook. */
import * as server from '@zerospin/sdk/server';

import { ShoppingProviders } from '../../../ShoppingProviders';

import { applyTrackingRefreshV1 } from './applyTrackingRefreshV1';
import { refreshExternalTrackingInfoDefinitionV1 } from './refreshExternalTrackingInfoDefinitionV1';

export const refreshExternalTrackingInfoV1 = server.makeExternalContract({
  definition: refreshExternalTrackingInfoDefinitionV1,
  request: ({ payload: { key, labelReference, sequence } }) =>
    ShoppingProviders.use(provider =>
      provider.refresh({ key, labelReference, sequence }),
    ),
  continuation: applyTrackingRefreshV1,
});
