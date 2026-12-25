import { upgradeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import * as Effect from 'effect/Effect';

import { reservationSlotV1 } from '../declarations/models/reservationSlotV1.ts';

import { accountSystemActorV3 } from './accountSystemActorV3.ts';
import { accountV1 } from './accountV1.ts';
import { probeAggregateReservationWorkDefinitionV2 } from './probeAggregateReservationWorkDefinitionV2.ts';
import { probeAggregateReservationWorkV2 } from './probeAggregateReservationWorkV2.ts';
import { recordVersionedAggregateProbeV1 } from './recordVersionedAggregateProbeV1.ts';
import { reserveV1 } from './reserveV1.ts';
import { viewerV2 } from './viewerV2.ts';

export const accountV2 = upgradeAggregate({
  version: 2,
  rebuildFrom: accountV1,
  models: { reservationSlot: reservationSlotV1 },
  actors: {
    system: accountSystemActorV3,
    viewer: viewerV2,
  },
  extensions: {
    reserve: makeAggregateContractExtension(reserveV1, {
      models: {},
      operations: {
        record: probeAggregateReservationWorkDefinitionV2.externalOperation,
        claim: reservationSlotV1.operations.create,
      },
      program: Effect.fn(function* (input) {
        const { payload, operations } = input;
        yield* operations.record({
          payload: { reservationId: payload.reservationId },
        });
        yield* operations.claim({
          resourceId: `slt_${payload.reservationId}`,
          attributes: { expiresAt: payload.expiresAt },
        });
      }),
    }),
  },

  external: { probeAggregateReservationWork: probeAggregateReservationWorkV2 },
  contracts: {
    recordVersionedAggregateProbe: recordVersionedAggregateProbeV1,
    requestProbe: null,
    retryAggregateProbe: null,
  },
});
