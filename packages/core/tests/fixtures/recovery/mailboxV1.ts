import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { authorV1 } from './authorV1.ts';
import { draftV1 } from './draftV1.ts';
import { folderV1 } from './folderV1.ts';
import { mailboxSystemV1 } from './mailboxSystemV1.ts';

export const mailboxV1 = makeAggregate({
  definition: defineAggregate({ name: 'mailbox' }),
  version: 1,
  models: { draft: draftV1, folder: folderV1 },
  actors: { system: mailboxSystemV1, author: authorV1 },
});
