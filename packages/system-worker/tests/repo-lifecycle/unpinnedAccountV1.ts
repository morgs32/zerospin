import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { memberAccountV1 } from '../chain-command-delivery/memberAccountV1.ts';

import { unpinnedMemberV1 } from './unpinnedMemberV1.ts';

export const unpinnedAccountV1 = makeAggregate({
  definition: memberAccountV1.definition,
  version: 1,
  actors: { member: unpinnedMemberV1 },
});
