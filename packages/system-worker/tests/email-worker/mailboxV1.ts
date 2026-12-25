import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { deliveryV1 } from './deliveryV1.ts';
import { inboundEmailV1 } from './inboundEmailV1.ts';

export const mailboxV1 = makeAggregate({
  definition: defineAggregate({ name: 'mailbox' }),
  version: 1,
  models: { delivery: deliveryV1 },
  actors: { inboundEmail: inboundEmailV1 },
});
