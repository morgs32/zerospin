import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { mailboxModelV1 } from './mailboxModelV1.ts';
import { mailboxV1 } from './mailboxV1.ts';

export const mailboxV2 = makeAggregateRelease(mailboxV1.definition, {
  version: 2,
  rebuildFrom: mailboxV1,
  models: { mailbox: mailboxModelV1 },
  actors: mailboxV1.actors,
  system: mailboxV1.system,
  api: mailboxV1.api,
});
