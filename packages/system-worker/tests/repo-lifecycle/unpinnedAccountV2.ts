import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { unpinnedAccountV1 } from './unpinnedAccountV1.ts';
import { unpinnedMemberV2 } from './unpinnedMemberV2.ts';

export const unpinnedAccountV2 = upgradeAggregate({
  rebuildFrom: unpinnedAccountV1,
  version: 2,
  actors: { member: unpinnedMemberV2 },
});
