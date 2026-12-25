import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV1 } from './accountV1.ts';
import { systemActorV3 } from './systemActorV3.ts';
import { viewerV3 } from './viewerV3.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: accountV1,
  actors: { system: systemActorV3, viewer: viewerV3 },
  contracts: { missingHere: null },
});
