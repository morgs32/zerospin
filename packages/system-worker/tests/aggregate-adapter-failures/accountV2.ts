import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import * as Effect from 'effect/Effect';

import { accountAggregate } from '../declarations/aggregates/accountAggregate.ts';
import { reservationSlotV1 } from '../declarations/models/reservationSlotV1.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import { accountV1 } from './accountV1.ts';
import { bookerV1 } from './bookerV1.ts';
import { recordAggregateProbe } from './probeAggregateReservationWorkV1.ts';
import {
  probeAggregateReservationWorkDefinitionV2,
  probeAggregateReservationWorkV2,
  recordVersionedAggregateProbe,
} from './probeAggregateReservationWorkV2.ts';
import { reserveV1 } from './reserveV1.ts';

export const accountV2 = makeAggregateRelease(accountAggregate, {
  version: 2,
  rebuildFrom: accountV1,
  models: { reservation: reservationV1, reservationSlot: reservationSlotV1 },
  actors: { booker: bookerV1 },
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
  system: {},
  external: { probeAggregateReservationWork: probeAggregateReservationWorkV2 },
  contracts: { recordAggregateProbe, recordVersionedAggregateProbe },
});
