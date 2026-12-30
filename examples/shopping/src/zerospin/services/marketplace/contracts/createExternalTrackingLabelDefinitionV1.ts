import * as sdk from '@zerospin/sdk';

import { LabelEvidence } from '../../../ShoppingEvidence';
import { order } from '../models/order/order';

export const createExternalTrackingLabelDefinitionV1 =
  sdk.defineServiceExternalContract({
    name: 'createExternalTrackingLabel',
    version: 1,
    payload: {
      orderId: sdk.modelId({ model: order }),
      key: sdk.primitives.text(),
    },
    response: LabelEvidence,
  });
