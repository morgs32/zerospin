import * as sdk from '@zerospin/sdk';

import { PaymentEvidence } from '../../../ShoppingEvidence';
import { order } from '../models/order/order';

export const processExternalPaymentDefinitionV1 =
  sdk.defineServiceExternalContract({
    name: 'processExternalPayment',
    version: 1,
    payload: {
      orderId: sdk.modelId({ model: order }),
      key: sdk.primitives.text(),
      total: sdk.primitives.integer(),
    },
    response: PaymentEvidence,
  });
