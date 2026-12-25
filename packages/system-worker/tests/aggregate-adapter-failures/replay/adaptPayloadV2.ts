import type { DownAdapterRefused } from '@zerospin/core/contracts/DownAdapterRefused';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import type { IAnyError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { adaptPayloadV1 } from './adaptPayloadV1.ts';

export const payloadAdapter = {
  down: (payload: {
    value: number;
  }): Effect.Effect<{ value: number } | typeof DownAdapterRefused, IAnyError> =>
    Effect.succeed(payload),
};

export const adaptPayloadV2 = upgradeContract({
  from: adaptPayloadV1,
  version: 2,
  down: ({ payload }) => payloadAdapter.down(payload),
});
