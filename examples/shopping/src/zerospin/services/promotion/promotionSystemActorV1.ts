import * as sdk from '@zerospin/sdk';
import * as server from '@zerospin/sdk/server';

import { commitPromotion } from './CommitPromotionV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { redeemPromotion } from './RedeemPromotionV1';
import { releasePromotion } from './ReleasePromotionV1';
import { reservePromotion } from './ReservePromotionV1';

const db = sdk.makeQueryDbVersion({
  models: { promotionReservation: promotionReservationV1 },
});
export const promotionSystemActorV1 = server.makeActor({
  definition: server.defineServiceActor({ name: 'system' }),
  version: 1,
  db,
  selections: {
    promotionReservation: db.findMany(db.models.promotionReservation),
  },
  contracts: {
    reservePromotion,
    commitPromotion,
    releasePromotion,
    redeemPromotion,
  },
});
