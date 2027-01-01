import { makeExternalContract } from '@zerospin/core/contracts/make/makeExternalContract';
import type { IInferCommandPayload } from '@zerospin/core/models/types';
import * as Effect from 'effect/Effect';

import {
  ExternalProbe,
  requestExternalProbe,
} from '../../../../tests/support/controlledExternalProbe.ts';

import { failingProbeDefinition } from './failingProbeDefinitionV1.ts';
import { finishFailingProbeV1 } from './finishFailingProbeV1.ts';

export const failingProbeV1 = makeExternalContract({
  definition: failingProbeDefinition,
  request: Effect.fn(function* (props: {
    payload: IInferCommandPayload<typeof failingProbeDefinition.payload>;
  }) {
    const { payload } = props;
    const { version } = yield* ExternalProbe;
    yield* requestExternalProbe(version, { ...payload, mode: 'success' });
    return 'received';
  }),
  continuation: finishFailingProbeV1,
});
