import { upgradeService } from '@zerospin/core/service/make/makeService';

import { approveEventExtension } from './approveEventExtension.ts';
import { eventsV1 } from './eventsV1.ts';

export const eventsV2 = upgradeService({
  version: 2,
  rebuildFrom: eventsV1,
  extensions: { approveEvent: approveEventExtension(2) },
});
