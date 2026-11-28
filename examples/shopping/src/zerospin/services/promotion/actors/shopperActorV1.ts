import * as sdk from '@zerospin/sdk';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { clerkCredentialsSchema } from '../../../claims';
import { verifyClerkIdentity } from '../../../verifyClerkIdentity';
import { promotionReservationV1 } from '../models/promotionReservation/PromotionReservationV1';

const db = sdk.makeQueryDbVersion({
  models: { promotionReservation: promotionReservationV1 },
});

export const shopperActorV1 = sdk.makeServiceActorRelease(
  sdk.defineServiceActor({ name: 'shopper' }),
  {
    version: 1,
    db,
    exposedModels: db.models,
    authentication: {
      credentialsSchema: clerkCredentialsSchema,
      authenticate: ({ credentials }) =>
        verifyClerkIdentity(credentials).pipe(
          Effect.map(userId => ({ userId })),
        ),
    },
    contracts: {},
    selections: {
      promotionReservation: db.query.promotionReservation.findMany({
        where: { aggregateId: { eq: sql.placeholder('userId') } },
      }),
    },
  },
);
