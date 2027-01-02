import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';

export const reminderV1 = makeActor({
  definition: defineServiceActor({ name: 'reminder' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  authentication: {
    identity: makeIdentity({ team: primitives.text() }),
    credentialsSchema: Schema.Never,
    authenticate: () => Effect.never,
  },
  authorize: () => Effect.void,
  scheduledContracts: { createReservation: createReservationV1 },
  onEvaluatedCommand: () => Effect.void,
});
