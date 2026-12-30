import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import type { IContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { membershipV1 } from './membershipV1.ts';
import { setAccessV1 } from './setAccessV1.ts';

const models = { membership: membershipV1 };
const canAccessMailboxInput = Schema.Struct({
  mailboxId: Schema.String,
  userId: Schema.String,
});
export const organizationV1 = makeAggregate({
  definition: { name: 'organization' },
  version: 1,
  actors: {},
  models,
  contracts: { setAccess: setAccessV1 },

  api: {
    canAccessMailbox: {
      input: canAccessMailboxInput,
      execute: (
        db: IContractReadDb<typeof models>,
        { mailboxId, userId }: typeof canAccessMailboxInput.Type,
      ) =>
        db
          .findFirst(membershipV1, {
            where: { mailboxId: { eq: mailboxId }, userId: { eq: userId } },
          })
          .pipe(Effect.map(member => member?.allowed === true)),
    },
  },
});
