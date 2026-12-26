import * as sdk from '@zerospin/sdk/server';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { ShoppingProvidersLive } from '../../ShoppingProvidersLive';

import { userActorV1 } from './actors/userActorV1';
import { applyPaymentObservationV1 } from './contracts/applyPaymentObservationV1';
import { applyPromotionCommitmentV1 } from './contracts/applyPromotionCommitmentV1';
import { applyPurchaseQuoteV1 } from './contracts/applyPurchaseQuoteV1';
import { applyTrackingLabelV1 } from './contracts/applyTrackingLabelV1';
import { applyTrackingRefreshV1 } from './contracts/applyTrackingRefreshV1';
import { createExternalTrackingLabelV1 } from './contracts/createExternalTrackingLabelV1';
import { createTrackingLabelV1 } from './contracts/createTrackingLabelV1';
import { getExternalPurchaseQuoteV1 } from './contracts/getExternalPurchaseQuoteV1';
import { markPaymentForReconciliationV1 } from './contracts/markPaymentForReconciliationV1';
import { processExternalPaymentV1 } from './contracts/processExternalPaymentV1';
import { refreshExternalTrackingInfoV1 } from './contracts/refreshExternalTrackingInfoV1';
import { updateTrackingInfoV1 } from './contracts/updateTrackingInfoV1';
import { cartV1 } from './models/cart/CartV1';
import { cartItemV1 } from './models/cartItem/CartItemV1';
import { purchaseV1 } from './models/purchase/PurchaseV1';
import { purchaseItemV1 } from './models/purchaseItem/PurchaseItemV1';
import { userAggregate } from './userAggregate';
import { userSystemActorV1 } from './userSystemActorV1';

export const userAggregateReleaseV1 = sdk.makeAggregate({
  definition: userAggregate,
  version: 1,
  layer: ShoppingProvidersLive,

  contracts: {
    createTrackingLabel: createTrackingLabelV1,
    updateTrackingInfo: updateTrackingInfoV1,
    applyPaymentObservation: applyPaymentObservationV1,
    applyPromotionCommitment: applyPromotionCommitmentV1,
    applyPurchaseQuote: applyPurchaseQuoteV1,
    applyTrackingLabel: applyTrackingLabelV1,
    applyTrackingRefresh: applyTrackingRefreshV1,
    markPaymentForReconciliation: markPaymentForReconciliationV1,
  },
  models: {
    cart: cartV1,
    cartItem: cartItemV1,
    purchase: purchaseV1,
    purchaseItem: purchaseItemV1,
  },
  external: {
    getExternalPurchaseQuote: getExternalPurchaseQuoteV1,
    processExternalPayment: processExternalPaymentV1,
    createExternalTrackingLabel: createExternalTrackingLabelV1,
    refreshExternalTrackingInfo: refreshExternalTrackingInfoV1,
  },
  api: {
    cartItemQuantity: {
      input: Schema.Struct({
        cartItemId: Schema.TemplateLiteral(['cit_', Schema.String]),
      }),
      execute: (db, { cartItemId }) =>
        db
          .findFirst(cartItemV1, { where: { id: { eq: cartItemId } } })
          .pipe(Effect.map(item => item?.quantity ?? null)),
    },
  },
  actors: {
    system: userSystemActorV1,
    user: userActorV1,
  },
});
