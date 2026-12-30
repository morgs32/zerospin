import { makeService } from '@zerospin/core/service/make/makeService';

import { conflictingSendMessageV1 } from './conflictingSendMessageV1.ts';
import { inboxMemberV1 } from './inboxMemberV1.ts';

export const conflictingInboxV1 = makeService({
  definition: { name: 'inbox' },
  version: 1,
  models: {},
  actors: { member: inboxMemberV1 },
  contracts: { sendMessage: conflictingSendMessageV1 },
});
