import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceActorRelease } from '@zerospin/core/serviceActor/make/makeServiceActorRelease';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 as createReservation } from '../declarations/contracts/createReservationV1.ts';
import { performReservationWorkV1 as performReservationWork } from '../declarations/contracts/performReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { probeCapabilityV2 as probeCapability2 } from './probeCapabilityV2.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const capabilityViewerV2 = makeServiceActorRelease(
  { name: 'capabilityViewer' },
  {
    version: 2,
    db: reservationQueries,
    exposedModels: { reservation },
    authentication: {
      credentialsSchema: Schema.Struct({ token: Schema.Literal('reader') }),
      claimsSchema: Schema.Struct({ role: Schema.String }),
      authenticate: () =>
        Effect.succeed({ userId: 'rsv_selected', role: 'reader' }),
    },
    contracts: {
      createReservation,
      performReservationWork,
      probeCapability: probeCapability2,
    },
    selections: {
      reservation: reservationQueries.query.reservation.findMany({
        where: {
          id: { eq: sql.placeholder('userId') },
        },
      }),
    },
  },
);
