import { makeService } from '@zerospin/core/service/make/makeService';

import { conflictingSendMessageV1 } from './conflictingSendMessageV1.ts';
import { inboxMemberV1 } from './inboxMemberV1.ts';
import { inboxMessageV1 } from './inboxMessageV1.ts';

export const conflictingInboxV1 = makeService({
  definition: { name: 'inbox' },
  version: 1,
  models: { inboxMessage: inboxMessageV1 },
  actors: { member: inboxMemberV1 },
  contracts: { sendMessage: conflictingSendMessageV1 },
});
