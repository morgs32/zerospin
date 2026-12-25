import { upgradeActor } from '@zerospin/core/actor/upgradeActor';

import { capabilityViewerV1 } from '../declarations/serviceActors/capabilityViewerV1.ts';

import { probeCapabilityV2 } from './probeCapabilityV2.ts';
export const capabilityViewerV2 = upgradeActor({
  from: capabilityViewerV1,
  version: 2,
  contracts: { probeCapability: probeCapabilityV2 },
});
