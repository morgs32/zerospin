import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { lineageV1 } from './lineageV1.ts';
import { refuseReplayV2 } from './refuseReplayV2.ts';
import { systemActorV2 } from './systemActorV2.ts';

export const systemActorV3 = upgradeActor({
  from: systemActorV2,
  contracts: { lineage: lineageV1, refuseReplay: refuseReplayV2 },
  deprecated: { contracts: { missingHere: null } },
});
