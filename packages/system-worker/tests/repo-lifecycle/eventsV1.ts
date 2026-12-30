import { makeService } from '@zerospin/core/service/make/makeService';

import { approvedEventV1 } from './approvedEventV1.ts';
import { approveEventExtension } from './approveEventExtension.ts';
import { approveEventV1 } from './approveEventV1.ts';

export const eventsV1 = makeService({
  definition: { name: 'events' },
  version: 1,
  models: { approvedEvent: approvedEventV1 },
  contracts: { approveEvent: approveEventV1 },
  extensions: { approveEvent: approveEventExtension(1) },
});
