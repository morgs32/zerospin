import { makeService } from '@zerospin/core/service/make/makeService';

import { authorEntryV1 } from './authorEntryV1.ts';
import { authorV1 } from './authorV1.ts';
import { recordAuthorExtensionV1 } from './recordAuthorV1.ts';

export const auditV1 = makeService({
  definition: { name: 'audit' },
  version: 1,
  models: { authorEntry: authorEntryV1 },
  extensions: { recordAuthor: recordAuthorExtensionV1 },
  actors: { author: authorV1 },
});
