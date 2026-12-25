import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { customerIdentity } from './customerIdentity.ts';
import { reserveSeatV1 } from './reserveSeatV1.ts';

const db = makeQueryDbVersion({ models: { reservation: reservationV1 } });

export const customerV1 = makeActor({
  definition: defineServiceActor({ name: 'customer' }),
  version: 1,
  db,
  authentication: {
    identity: customerIdentity,
    credentialsSchema: Schema.Struct({ token: Schema.Literal('customer') }),
    authenticate: () =>
      Effect.succeed({ identity: { userId: 'verified' }, claims: {} }),
  },
  selections: { reservation: db.findMany(reservationV1) },
  contracts: { reserveSeat: reserveSeatV1 },
});
