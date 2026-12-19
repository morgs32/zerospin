import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { appendV1 } from './appendV1.ts';
import { mailboxModelV1 } from './mailboxModelV1.ts';
import { organizationV1 } from './organizationV1.ts';

const queries = makeQueryDbVersion({ models: { mailbox: mailboxModelV1 } });

export const webV1 = makeAggregateActorRelease(
  { name: 'web' },
  {
    version: 1,
    db: queries,
    exposedModels: { mailbox: mailboxModelV1 },
    authentication: {
      credentialsSchema: Schema.Struct({ userId: Schema.String }),
      authenticate: ({ aggregateId, credentials }) =>
        Effect.succeed({ aggregateId, ...credentials }),
    },
    sessionAccess: {
      aggregateApis: { organization: organizationV1 },
      check: Effect.fn(function* (props) {
        const {
          db,
          aggregateId,
          userId,
          aggregateApis: { organization },
        } = props;
        const mailbox = yield* db.findFirst(mailboxModelV1);
        if (!mailbox) return null;
        return yield* organization(mailbox.organizationId).mailboxAccessSince({
          mailboxId: aggregateId,
          userId,
        });
      }),
    },
    selections: { mailbox: queries.findMany(mailboxModelV1) },
    contracts: { append: appendV1 },
  },
);
