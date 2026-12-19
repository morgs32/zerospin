import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';

import { mailboxV1 } from './mailboxV1.ts';

export const mailboxV2 = makeAggregateRelease(mailboxV1.definition, {
  version: 2,
  rebuildFrom: mailboxV1,
  models: mailboxV1.models,
  actors: mailboxV1.actors,
  system: mailboxV1.system,
  api: mailboxV1.api,
});
