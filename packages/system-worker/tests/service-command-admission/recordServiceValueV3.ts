import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import * as Effect from 'effect/Effect';

import { recordServiceValueV2 } from './recordServiceValueV2.ts';

export const recordServiceValueV3 = upgradeContract({
  from: recordServiceValueV2,
  version: 3,
  down: ({ payload }) => Effect.succeed(payload),
});
