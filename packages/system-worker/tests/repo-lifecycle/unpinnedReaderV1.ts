import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservations } from '../service-materialization/reservationsV1.ts';

export const unpinnedReaderV1 = makeActor({
  definition: defineServiceActor({ name: 'reader' }),
  version: 1,
  db: reservations.actors.reader.db,
  authentication: reservations.actors.reader.authentication,
  selections: {},
  accessSchema: Schema.Struct({ role: Schema.String }),
  authorize: () => Effect.succeed({ role: 'reader' }),
});
