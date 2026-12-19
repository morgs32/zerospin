import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { membershipV1 } from './membershipV1.ts';
import { setAccessV1 } from './setAccessV1.ts';

export const organizationV1 = makeAggregateRelease(
  { name: 'organization' },
  {
    version: 1,
    models: { membership: membershipV1 },
    actors: {},
    system: { setAccess: setAccessV1 },
    api: {
      mailboxAccessSince: {
        input: Schema.Struct({
          mailboxId: Schema.String,
          userId: Schema.String,
        }),
        execute: (db, { mailboxId, userId }) =>
          db
            .findFirst(membershipV1, {
              where: { mailboxId: { eq: mailboxId }, userId: { eq: userId } },
            })
            .pipe(Effect.map(member => member?.grantedAt ?? null)),
      },
    },
  },
);
