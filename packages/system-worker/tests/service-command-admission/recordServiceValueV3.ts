import { upgradeServiceContractRelease } from '@zerospin/core/contracts/make/upgradeServiceContractRelease';
import * as Effect from 'effect/Effect';

import { recordServiceValueV2 } from './recordServiceValueV2.ts';

export const recordServiceValueV3 = upgradeServiceContractRelease(
  recordServiceValueV2,
  {
    version: 3,
    down: ({ payload }) => Effect.succeed(payload),
  },
);
