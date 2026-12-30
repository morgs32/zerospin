import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { prefixId } from '@zerospin/core/models/prefixId';
import { primitives } from '@zerospin/shapes';

import { employeePreferenceV1 } from './employeePreferenceV1.ts';

export const preferencesV1 = makeContract({
  definition: defineServiceContract('preferences'),
  version: 1,
  payload: {
    book: primitives.boolean(),
    showReservations: primitives.boolean(),
    showName: primitives.boolean(),
  },
});

export const preferencesExtensionV1 = makeServiceContractExtension(
  preferencesV1,
  {
    models: {},
    operations: { record: employeePreferenceV1.operations.create },
    program: ({ commandId, operations, payload }) =>
      operations.record({
        resourceId: prefixId(employeePreferenceV1, commandId),
        attributes: payload,
      }),
  },
);
