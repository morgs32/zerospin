import { upgradeActor } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Deprecate the Member's existing sendMessage grant.
import { memberV2 } from '../../src/zerospin/actors/memberV2.ts';

export const memberV3 = upgradeActor({
  from: memberV2,
  deprecated: { contracts: { sendMessage: memberV2.contracts.sendMessage } },
});
