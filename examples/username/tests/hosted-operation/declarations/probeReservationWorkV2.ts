import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  ExternalProbe,
  requestExternalProbe,
} from '../../../../../tests/support/controlledExternalProbe.ts';

import { completePinnedProbeV1 } from './completePinnedProbeV1.ts';
import { probeReservationWorkDefinitionV2 } from './probeReservationWorkDefinitionV2.ts';

export const probeReservationWorkV2 = makeExternalContract({
  definition: probeReservationWorkDefinitionV2,
  request: Effect.fn(function* (props: {
    payload: IInferCommandPayload<
      typeof probeReservationWorkDefinitionV2.payload
    >;
  }) {
    const { payload } = props;
    const { version } = yield* ExternalProbe;
    const response = yield* requestExternalProbe(version, payload);
    return Schema.decodeUnknownSync(probeReservationWorkDefinitionV2.response)(
      response,
    );
  }),
  continuation: completePinnedProbeV1,
});
