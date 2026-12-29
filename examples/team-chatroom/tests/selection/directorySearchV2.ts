import { upgradeService } from '@zerospin/sdk/server';

// oxlint-disable-next-line eslint/no-restricted-imports -- Use the registered Team definition.
import { team } from '../../src/zerospin/team.ts';

import { directorySearchV1 } from './directorySearchV1.ts';
import { directory } from './directoryV1.ts';

export const directorySearchV2 = upgradeService({
  rebuildFrom: directorySearchV1,
  version: 2,
  subscriptions: {
    directory: { aggregate: team, version: 3, actor: directory },
  },
});
