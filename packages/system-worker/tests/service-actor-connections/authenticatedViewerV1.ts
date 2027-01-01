import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { defineServiceActor } from '@zerospin/core/serviceActor/defineServiceActor';
import { makeZerospinError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { createReservationV1 } from '../declarations/contracts/createReservationV1.ts';
import { reservationNoteV1 as reservationNote } from '../service-queries/reservationNoteV1.ts';

const noteQueries = makeQueryDbVersion({ models: { reservationNote } });

export const authenticatedViewerV1 = makeActor({
  definition: defineServiceActor({ name: 'authenticatedViewer' }),
  version: 1,
  db: noteQueries,
  exposedModels: { reservationNote },
  session: {
    initialize: {
      command: createReservationV1,
      payload: ({ identity }) =>
        Effect.sync(() => {
          if (identity.userId === 'rsv_authenticated') return;
          return {
            reservationId: identity.userId,
            expiresAt: identity.userId === 'rsv_failed' ? -2 : 60000,
          };
        }),
    },
  },
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ token: Schema.String }),
    authenticate: ({ credentials }) => {
      if (
        credentials.token !== 'reader' &&
        credentials.token !== 'provision' &&
        credentials.token !== 'untimed-provision' &&
        credentials.token !== 'failed-provision' &&
        credentials.token !== 'invalid-result'
      ) {
        return Effect.fail(makeZerospinError('fixture-credentials-refused'));
      }
      return Effect.succeed({
        identity: {
          userId: ['provision', 'untimed-provision'].includes(credentials.token)
            ? 'rsv_provision'
            : credentials.token === 'failed-provision'
              ? 'rsv_failed'
              : 'rsv_authenticated',
        },
        ...(credentials.token === 'provision'
          ? { expiresAt: Date.UTC(2100, 0, 1) }
          : {}),
        ...(credentials.token === 'invalid-result' ? { untrusted: true } : {}),
      });
    },
  },
  contracts: {},
  selections: {
    reservationNote: noteQueries.findMany(reservationNote, {
      where: {
        reservationId: { eq: sql.placeholder('userId') },
      },
    }),
  },
});
