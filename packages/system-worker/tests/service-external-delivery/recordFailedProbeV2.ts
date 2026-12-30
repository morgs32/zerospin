import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { prefixId } from '@zerospin/core/models/prefixId';

import { probeActivityV1 } from './probeActivityV1.ts';

export const recordFailedProbeV2 = makeContract({
  definition: defineServiceContract('recordFailedProbe'),
  version: 2,
  payload: {},
});

export const recordFailedProbeExtensionV2 = makeServiceContractExtension(
  recordFailedProbeV2,
  {
    models: {},
    operations: { record: probeActivityV1.operations.create },
    program: ({ commandId, operations }) =>
      operations.record({
        resourceId: prefixId(probeActivityV1, commandId),
        attributes: { state: 'failure-recorded' },
      }),
  },
);
