import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import { primitives } from '@zerospin/shapes';

import { recordServiceValueV1 } from './recordServiceValueV1.ts';

export const recordServiceValueV2 = upgradeContract({
  from: recordServiceValueV1,
  version: 2,
  payload: { value: primitives.text() },
  up: ({ payload }) => ({ value: String(payload.value) }),
  down: ({ payload }) => ({ value: Number(payload.value) }),
});
