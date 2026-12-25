import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { mailboxV1 } from './mailboxV1.ts';

export const mailboxV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: mailboxV1,
});
