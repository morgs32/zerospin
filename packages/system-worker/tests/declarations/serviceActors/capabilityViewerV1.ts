import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 as createReservation } from '../contracts/createReservationV1.ts';
import { performReservationWorkV1 as performReservationWork } from '../contracts/performReservationWorkV1.ts';
import { probeCapabilityV1 as probeCapability } from '../contracts/probeCapabilityV1.ts';
import { reservationV1 as reservation } from '../models/reservationV1.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const capabilityViewerV1 = makeActor({
  definition: defineServiceActor({ name: 'capabilityViewer' }),
  version: 1,
  db: reservationQueries,
  session: { exposedModels: { reservation } },
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ token: Schema.Literal('reader') }),
    claimsSchema: Schema.Struct({ role: Schema.String }),
    authenticate: () =>
      Effect.succeed({
        identity: { userId: 'rsv_selected' },
        claims: { role: 'reader' },
      }),
  },
  contracts: {
    createReservation,
    performReservationWork,
    probeCapability,
  },
  selections: {
    reservation: reservationQueries.findMany(reservation, {
      where: {
        id: { eq: sql.placeholder('userId') },
      },
    }),
  },
});
