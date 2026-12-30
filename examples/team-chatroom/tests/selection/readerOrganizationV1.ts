import { makeAggregate } from '@zerospin/sdk/server';

import { attachmentReaderV1 } from './attachmentReaderV1.ts';
import { attachmentSubscriptions } from './filesV1.ts';
import { localMessageV1 } from './localMessageV1.ts';
import { organizationAggregate } from './mutualDefinitions.ts';

export const readerOrganizationV1 = makeAggregate({
  definition: organizationAggregate,
  version: 1,
  models: { message: localMessageV1 },
  actors: { reader: attachmentReaderV1 },
  subscriptions: attachmentSubscriptions,
});
