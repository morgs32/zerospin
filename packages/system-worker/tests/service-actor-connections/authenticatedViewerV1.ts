import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceActorRelease } from '@zerospin/core/serviceActor/make/makeServiceActorRelease';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

const reservationQueries = makeQueryDbVersion({ models: { reservation } });

export const authenticatedViewerV1 = makeServiceActorRelease(
  { name: 'authenticatedViewer' },
  {
    version: 1,
    db: reservationQueries,
    exposedModels: { reservation },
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
      reservation: reservationQueries.query.reservation.findMany({
        where: {
          id: { eq: sql.placeholder('userId') },
        },
      }),
    },
  },
);
