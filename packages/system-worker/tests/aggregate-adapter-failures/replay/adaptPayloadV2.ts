import type { AdapterRefused } from '@zerospin/core/contracts/AdapterRefused';
import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';

import { adaptPayloadV1 } from './adaptPayloadV1.ts';

export const payloadAdapter = {
  down: (payload: {
    value: number;
  }): { value: number } | typeof AdapterRefused => payload,
};

export const adaptPayloadV2 = upgradeContract({
  from: adaptPayloadV1,
  version: 2,
  down: ({ payload }) => payloadAdapter.down(payload),
});
