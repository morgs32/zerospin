import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { prefixId } from '@zerospin/core/models/prefixId';

import { authorEntryV1 } from './authorEntryV1.ts';
import { authorIdentity } from './authorIdentity.ts';

export const recordAuthorV1 = makeContract({
  definition: defineServiceContract('recordAuthor'),
  version: 1,
  payload: { authorId: authorIdentity.userId },
});
export const recordAuthorExtensionV1 = makeServiceContractExtension(
  recordAuthorV1,
  {
    models: {},
    operations: { record: authorEntryV1.operations.create },
    program: ({ commandId, operations, payload }) =>
      operations.record({
        resourceId: prefixId(authorEntryV1, commandId),
        attributes: { authorId: payload.authorId },
      }),
  },
);
