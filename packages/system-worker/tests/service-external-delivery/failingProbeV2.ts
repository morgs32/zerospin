import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { prefixId } from '@zerospin/core/models/prefixId';

import { probeActivityV1 } from './probeActivityV1.ts';

export const failingProbeV2 = makeContract({
  definition: defineServiceContract('failingProbe'),
  version: 2,
  payload: {},
});

export const failingProbeExtensionV2 = makeServiceContractExtension(
  failingProbeV2,
  {
    models: {},
    operations: { record: probeActivityV1.operations.create },
    program: ({ commandId, operations }) =>
      operations.record({
        resourceId: prefixId(probeActivityV1, commandId),
        attributes: { state: 'probe-failure' },
      }),
  },
);
