import * as sdk from '@zerospin/sdk/server';

import { shopperActorV1 } from './actors/shopperActorV1';
import { expireReservationV1 } from './ExpireReservationV1';
import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { promotionService } from './promotionService';
import { promotionSystemActorV1 } from './promotionSystemActorV1';

export const promotionServiceReleaseV1 = sdk.makeService({
  definition: promotionService,
  version: 1,
  contracts: { expireReservation: expireReservationV1 },
  models: { promotionReservation: promotionReservationV1 },
  actors: {
    system: promotionSystemActorV1,
    shopper: shopperActorV1,
  },
});
