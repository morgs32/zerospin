import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';

import { accountV1 } from './accountV1.ts';
import { adaptPayloadV2 } from './adaptPayloadV2.ts';
import { lineageV1 } from './lineageV1.ts';
import { refuseReplayV2 } from './refuseReplayV2.ts';
import { viewerV2 } from './viewerV2.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: accountV1,
  actors: { viewer: viewerV2 },
  endSupport: ['afterRefusal', 'missingHere'],
  contracts: {
    afterRefusal: null,
    adaptPayload: adaptPayloadV2,
    lineage: lineageV1,
    refuseReplay: refuseReplayV2,
    missingHere: null,
  },
});
