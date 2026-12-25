import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { SessionAccessDenied } from '@zerospin/core/aggregateActor/SessionAccessDenied';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { appendV1 } from './appendV1.ts';
import { mailboxModelV1 } from './mailboxModelV1.ts';
import { organizationV1 } from './organizationV1.ts';

const queries = makeQueryDbVersion({ models: { mailbox: mailboxModelV1 } });

export const webV1 = makeActor({
  definition: defineAggregateActor({ name: 'web' }),
  version: 1,
  db: queries,
  session: { exposedModels: { mailbox: mailboxModelV1 } },
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ userId: Schema.String }),
    authenticate: ({ credentials }) =>
      Effect.succeed({ identity: credentials, claims: {} }),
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
      if (!mailbox) return yield* new SessionAccessDenied();
      const allowed = yield* organization(
        mailbox.organizationId,
      ).canAccessMailbox({
        mailboxId: aggregateId,
        userId,
      });
      if (!allowed) return yield* new SessionAccessDenied();
    }),
  },
  selections: { mailbox: queries.findMany(mailboxModelV1) },
  contracts: { append: appendV1 },
});
