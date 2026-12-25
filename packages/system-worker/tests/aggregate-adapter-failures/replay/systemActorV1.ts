import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';

import { adaptPayloadV1 } from './adaptPayloadV1.ts';
import { afterRefusalV1 } from './afterRefusalV1.ts';
import { lineageV2 } from './lineageV2.ts';
import { missingHereV1 } from './missingHereV1.ts';
import { refuseReplayV1 } from './refuseReplayV1.ts';

export const systemActorV1 = makeActor({
  definition: defineAggregateActor({ name: 'system' }),
  version: 1,
  db: makeQueryDbVersion({ models: {} }),
  selections: {},
  contracts: {
    adaptPayload: adaptPayloadV1,
    afterRefusal: afterRefusalV1,
    missingHere: missingHereV1,
    lineage: lineageV2,
    refuseReplay: refuseReplayV1,
  },
});
