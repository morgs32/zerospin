import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';
import { sql } from 'drizzle-orm';

import { shoppingLogin } from '../../../verifyClerkIdentity';
import { promotionReservationV1 } from '../models/promotionReservation/PromotionReservationV1';

const db = sdk.makeQueryDbVersion({
  models: { promotionReservation: promotionReservationV1 },
});

export const shopperActorV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'shopper' }),
  version: 1,
  db,
  exposedModels: db.models,
  session: {},
  authentication: shoppingLogin,
  contracts: {},
  selections: {
    promotionReservation: db.findMany(promotionReservationV1, {
      where: { aggregateId: { eq: sql.placeholder('userId') } },
    }),
  },
});
