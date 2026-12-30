import { makeAggregate } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Give Organization the same model declaration as Files.
import { messageV1 } from '../../src/zerospin/models/messageV1.ts';

import { attachmentSubscriptions } from './filesV1.ts';
import { joiningReaderV1 } from './joiningReaderV1.ts';
import { organizationAggregate } from './mutualDefinitions.ts';

export const joiningOrganizationV1 = makeAggregate({
  definition: organizationAggregate,
  version: 1,
  models: { message: messageV1 },
  actors: { reader: joiningReaderV1 },
  subscriptions: attachmentSubscriptions,
});
