import * as sdk from '@zerospin/sdk/server';

import { promotionReservationV1 } from './models/promotionReservation/PromotionReservationV1';
import { promotionService } from './promotionService';
import { promotionSystemActorV1 } from './promotionSystemActorV1';

export const promotionServiceReleaseV1 = sdk.makeService({
  definition: promotionService,
  version: 1,
  models: { promotionReservation: promotionReservationV1 },
  actors: {
    system: promotionSystemActorV1,
  },
});
