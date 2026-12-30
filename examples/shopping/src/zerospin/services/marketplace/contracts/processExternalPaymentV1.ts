/* oxlint-disable react-hooks/rules-of-hooks -- Effect Context service use is not a React hook. */
import * as server from '@zerospin/sdk/server';

import { ShoppingProviders } from '../../../ShoppingProviders';

import { processExternalPaymentDefinitionV1 } from './processExternalPaymentDefinitionV1';

export const processExternalPaymentV1 = server.makeExternalContract({
  definition: processExternalPaymentDefinitionV1,
  request: ({ payload: { key, total } }) =>
    ShoppingProviders.use(provider => provider.pay({ key, total })),
});
