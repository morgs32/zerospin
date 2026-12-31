import { ActorAccessDenied } from '@zerospin/core/actor/ActorAccessDenied';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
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
  exposedModels: { mailbox: mailboxModelV1 },
  session: {},
  authentication: {
    identity: makeIdentity({ userId: primitives.text() }),
    credentialsSchema: Schema.Struct({ userId: Schema.String }),
    authenticate: ({ credentials }) =>
      Effect.succeed({ identity: credentials, claims: {} }),
  },
  aggregateApis: { organization: organizationV1 },
  authorize: props =>
    Effect.gen(function* () {
      const {
        db,
        aggregateId,
        identity: { userId },
        aggregateApis: { organization },
      } = props;
      const mailbox = yield* db.findFirst(mailboxModelV1);
      if (!mailbox) return yield* new ActorAccessDenied();
      const result = yield* organization(
        mailbox.organizationId,
      ).canAccessMailbox({
        mailboxId: aggregateId,
        userId,
      });
      if (result._tag === 'Failure') return yield* Effect.fail(result.failure);
      if (!result.success) return yield* new ActorAccessDenied();
    }),
  selections: { mailbox: queries.findMany(mailboxModelV1) },
  contracts: { append: appendV1 },
});
