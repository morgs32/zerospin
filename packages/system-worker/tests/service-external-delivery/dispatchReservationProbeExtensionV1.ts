import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import * as Effect from 'effect/Effect';

import { createUserV1 } from './createUserV1.ts';
import { dispatchReservationProbeV1 } from './dispatchReservationProbeV1.ts';
import { finishReservedUserV1 } from './finishReservedUserV1.ts';
import { probeReservedUserDefinitionV1 } from './probeReservedUserDefinitionV1.ts';
import { usersService } from './usersService.ts';

export const dispatchReservationProbeExtensionV1 = makeServiceContractExtension(
  dispatchReservationProbeV1,
  {
    models: {},
    operations: {
      register: makeCommandOperation({
        destination: { service: usersService, version: 1 },
        contract: createUserV1,
        continuation: finishReservedUserV1,
      }),
      probe: probeReservedUserDefinitionV1.externalOperation,
    },
    program: Effect.fn(function* ({ payload, operations }) {
      const { reservationId } = payload;
      yield* operations.register({
        payload: {
          userId: `usr_${reservationId}`,
          aggregateId: reservationId,
          username: 'juniper',
        },
      });
      yield* operations.probe({ payload });
    }),
  },
);
