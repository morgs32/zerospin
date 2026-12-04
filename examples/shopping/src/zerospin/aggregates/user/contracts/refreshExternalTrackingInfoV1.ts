/* oxlint-disable react-hooks/rules-of-hooks -- Effect Context service use is not a React hook. */
import * as sdk from '@zerospin/sdk';

import { ShoppingProviders } from '../../../ShoppingProviders';

import { applyTrackingRefreshV1 } from './applyTrackingRefreshV1';
import { refreshExternalTrackingInfoDefinitionV1 } from './refreshExternalTrackingInfoDefinitionV1';

export const refreshExternalTrackingInfoV1 =
  sdk.makeAggregateExternalContractRelease(
    refreshExternalTrackingInfoDefinitionV1,
    {
      request: ({ payload }) =>
        ShoppingProviders.use(provider => provider.refresh(payload)),
      onSuccess: {
        contract: applyTrackingRefreshV1,
        payload: ({ payload, response }) => ({
          ...payload,
          tracking: response,
        }),
      },
      onFailure: {
        contract: applyTrackingRefreshV1,
        payload: ({ payload }) => ({ ...payload, tracking: null }),
      },
    },
  );
