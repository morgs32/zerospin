import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';

import { checkoutStatusV1 } from './checkoutStatusV1.ts';
import { makeRecordCheckoutNote } from './recordCheckoutNoteV1.ts';

const db = makeQueryDbVersion({ models: { checkoutStatus: checkoutStatusV1 } });

export function makeCheckoutRecorder() {
  return makeActor({
    definition: defineAggregateActor({ name: 'recorder' }),
    version: 1,
    authentication: viewerV1.authentication,
    db,
    accessSchema: Schema.Struct({
      canRecord: Schema.Boolean,
      note: Schema.Null,
    }),
    authorize: ({ identity }) =>
      identity.userId.startsWith('new-')
        ? Effect.die('Checkout V1 policy ran for a V2 original')
        : Effect.succeed({
            canRecord: identity.userId !== 'old-bob',
            note: null,
          }),
    selections: { checkoutStatus: db.findMany(checkoutStatusV1) },
    contracts: { recordCheckoutNote: makeRecordCheckoutNote() },
    guards: {
      recordCheckoutNote: ({ access, failures }) =>
        Effect.gen(function* () {
          const canRecord = yield* access.canRecord;
          const note = yield* access.note;
          if (!canRecord || note !== null) {
            return yield* failures.forbidden.make({});
          }
        }),
    },
  });
}
