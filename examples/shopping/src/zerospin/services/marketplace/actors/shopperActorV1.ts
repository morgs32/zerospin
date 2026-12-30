import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

import { shoppingLogin } from '../../../verifyClerkIdentity';
import { checkoutV1 } from '../models/checkout/CheckoutV1';
import { orderV1 } from '../models/order/OrderV1';
import { promotionReservationV1 } from '../models/promotionReservation/PromotionReservationV1';
import { retryCheckout } from '../RetryCheckoutV1';
import { retryPayment } from '../RetryPaymentV1';

const db = sdk.makeQueryDbVersion({
  models: {
    promotionReservation: promotionReservationV1,
    checkout: checkoutV1,
    order: orderV1,
  },
});

export const shopperActorV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'shopper' }),
  version: 1,
  db,
  exposedModels: db.models,
  session: {},
  authentication: shoppingLogin,
  contracts: { retryCheckout, retryPayment },
  selections: {
    checkout: db.findMany(checkoutV1, {
      where: { userId: { eq: sql.placeholder('userId') } },
    }),
    order: db.findMany(orderV1, {
      where: { userId: { eq: sql.placeholder('userId') } },
    }),
    promotionReservation: db.findMany(promotionReservationV1, {
      where: { userId: { eq: sql.placeholder('userId') } },
    }),
  },
});
