import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { adaptPayloadV2 } from './adaptPayloadV2.ts';
import { lineageV1 } from './lineageV1.ts';
import { refuseReplayV2 } from './refuseReplayV2.ts';
import { systemActorV2 } from './systemActorV2.ts';

export const systemActorV3 = upgradeActor({
  from: systemActorV2,
  contracts: {
    adaptPayload: adaptPayloadV2,
    lineage: lineageV1,
    refuseReplay: refuseReplayV2,
  },
  deprecated: { contracts: { missingHere: null } },
});
