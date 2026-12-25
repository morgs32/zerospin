import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { membershipV1 } from './membershipV1.ts';
import { organizationSystemActorV1 } from './organizationSystemActorV1.ts';

export const organizationV1 = makeAggregate({
  definition: { name: 'organization' },
  version: 1,
  models: { membership: membershipV1 },
  actors: {
    system: organizationSystemActorV1,
  },

  api: {
    canAccessMailbox: {
      input: Schema.Struct({
        mailboxId: Schema.String,
        userId: Schema.String,
      }),
      execute: (db, { mailboxId, userId }) =>
        db
          .findFirst(membershipV1, {
            where: { mailboxId: { eq: mailboxId }, userId: { eq: userId } },
          })
          .pipe(Effect.map(member => member?.allowed === true)),
    },
  },
});
