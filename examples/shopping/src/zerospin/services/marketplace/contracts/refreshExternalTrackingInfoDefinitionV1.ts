import * as sdk from '@zerospin/sdk';

import { TrackingEvidence } from '../../../ShoppingEvidence';
import { order } from '../models/order/order';

export const refreshExternalTrackingInfoDefinitionV1 =
  sdk.defineServiceExternalContract({
    name: 'refreshExternalTrackingInfo',
    version: 1,
    payload: {
      orderId: sdk.modelId({ model: order }),
      key: sdk.primitives.text(),
      labelReference: sdk.primitives.text(),
      sequence: sdk.primitives.integer(),
    },
    response: TrackingEvidence,
  });
