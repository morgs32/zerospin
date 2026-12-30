import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { prefixId } from '@zerospin/core/models/prefixId';
import { vi } from 'vitest';

import { receivedCommandV1 } from '../declarations/models/receivedCommandV1.ts';

export const program = vi.fn();
export const update = makeContract({
  definition: defineAggregateContract('update'),
  version: 1,
  payload: {},
});
export const updateExtension = makeAggregateContractExtension(update, {
  models: {},
  operations: { record: receivedCommandV1.operations.create },
  program: ({ commandId, operations }) => {
    program();
    return operations.record({
      resourceId: prefixId(receivedCommandV1, commandId),
      attributes: { commandId },
    });
  },
});
