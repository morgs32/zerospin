import { upgradeContract } from '@zerospin/core/contracts/make/upgradeContract';
import * as Effect from 'effect/Effect';

import { probeCapabilityV1 as probeCapability } from '../declarations/contracts/probeCapabilityV1.ts';

export const probeCapabilityV2 = upgradeContract({
  from: probeCapability,
  version: 2,
  up: () => Effect.succeed({}),
  down: () => Effect.succeed({}),
  program: () => Effect.void,
});
