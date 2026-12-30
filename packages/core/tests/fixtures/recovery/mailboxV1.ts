import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { authorV1 } from './authorV1.ts';
import { createFolderV1 } from './createFolderV1.ts';
import { draftV1 } from './draftV1.ts';
import { folderV1 } from './folderV1.ts';

export const mailboxV1 = makeAggregate({
  definition: defineAggregate({ name: 'mailbox' }),
  version: 1,
  models: { draft: draftV1, folder: folderV1 },
  actors: { author: authorV1 },
  contracts: { createFolder: createFolderV1 },
});
