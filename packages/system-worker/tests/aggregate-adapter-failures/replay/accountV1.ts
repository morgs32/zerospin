import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { adaptPayloadV1 } from './adaptPayloadV1.ts';
import { afterRefusalV1 } from './afterRefusalV1.ts';
import { lineageV2 } from './lineageV2.ts';
import { missingHereV1 } from './missingHereV1.ts';
import { refuseReplayV1 } from './refuseReplayV1.ts';
import { replayProbeV1 } from './replayProbeV1.ts';
import { viewerV1 } from './viewerV1.ts';

export const accountV1 = makeAggregate({
  definition: { name: 'account' },
  version: 1,
  models: { replayProbe: replayProbeV1 },
  actors: { viewer: viewerV1 },
  contracts: {
    adaptPayload: adaptPayloadV1,
    afterRefusal: afterRefusalV1,
    missingHere: missingHereV1,
    lineage: lineageV2,
    refuseReplay: refuseReplayV1,
  },
});
