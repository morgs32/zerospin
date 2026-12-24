import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceActorRelease } from '@zerospin/core/serviceActor/make/makeServiceActorRelease';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationNoteV1 as reservationNote } from '../service-queries/reservationNoteV1.ts';

const noteQueries = makeQueryDbVersion({ models: { reservationNote } });

export const authenticatedViewerV1 = makeServiceActorRelease(
  { name: 'authenticatedViewer' },
  {
    version: 1,
    db: noteQueries,
    exposedModels: { reservationNote },
    authentication: {
      claimsSchema: Schema.Struct({ role: Schema.String }),
      credentialsSchema: Schema.Struct({ token: Schema.String }),
      authenticate: ({ credentials }) => {
        if (
          credentials.token !== 'reader' &&
          credentials.token !== 'invalid-result'
        ) {
          return Effect.fail(makeZerospinError('fixture-credentials-refused'));
        }
        return Effect.succeed({
          userId: 'rsv_authenticated',
          role: 'reader',
          ...(credentials.token === 'invalid-result'
            ? { untrusted: true }
            : {}),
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
  },
);
