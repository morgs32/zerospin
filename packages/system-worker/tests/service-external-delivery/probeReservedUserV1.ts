import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import * as Effect from 'effect/Effect';

import {
  ExternalProbe,
  requestExternalProbe,
} from '../../../../tests/support/controlledExternalProbe.ts';

import { finishReservedProbeV1 } from './finishReservedProbeV1.ts';
import { probeReservedUserDefinitionV1 } from './probeReservedUserDefinitionV1.ts';

export const probeReservedUserV1 = makeExternalContract({
  definition: probeReservedUserDefinitionV1,
  request: Effect.fn(function* ({
    payload,
  }: {
    payload: IInferCommandPayload<typeof probeReservedUserDefinitionV1.payload>;
  }) {
    const { version } = yield* ExternalProbe;
    yield* requestExternalProbe(version, {
      reservationId: payload.reservationId,
      mode: 'success',
    });
    return 40 + version;
  }),
  continuation: finishReservedProbeV1,
});
