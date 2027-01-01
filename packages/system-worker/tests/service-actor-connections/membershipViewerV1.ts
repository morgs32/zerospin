import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

const db = makeQueryDbVersion({ models: { reservation } });
export const membershipViewerV1 = makeActor({
  definition: defineServiceActor({ name: 'membershipViewer' }),
  version: 1,
  db,
  exposedModels: { reservation },
  session: {},
  membership: 'reservation',
  authentication: {
    identity: makeIdentity({ id: primitives.id({ abbreviation: 'rsv' }) }),
    credentialsSchema: Schema.Struct({ token: Schema.Literal('reader') }),
    claimsSchema: Schema.Struct({}),
    authenticate: () =>
      Effect.succeed({ identity: { id: 'rsv_member' as const }, claims: {} }),
  },
  selections: { reservation: db.findMany(reservation) },
});
