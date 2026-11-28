import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceActorRelease } from '@zerospin/core/serviceActor/make/makeServiceActorRelease';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 as createReservation } from '../contracts/createReservationV1.ts';
import { performReservationWorkV1 as performReservationWork } from '../contracts/performReservationWorkV1.ts';
import { probeCapabilityV1 as probeCapability } from '../contracts/probeCapabilityV1.ts';
import { reservationV1 as reservation } from '../models/reservationV1.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const capabilityViewerV1 = makeServiceActorRelease(
  { name: 'capabilityViewer' },
  {
    version: 1,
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
      probeCapability,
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
