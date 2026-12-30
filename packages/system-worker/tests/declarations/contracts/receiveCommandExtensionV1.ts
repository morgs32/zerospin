import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { prefixId } from '@zerospin/core/models/prefixId';

import { receivedCommandV1 } from '../models/receivedCommandV1.ts';

import { receiveCommandV1 } from './receiveCommandV1.ts';

export const receiveCommandExtensionV1 = makeAggregateContractExtension(
  receiveCommandV1,
  {
    models: {},
    operations: { create: receivedCommandV1.operations.create },
    program: ({ commandId, operations }) =>
      operations.create({
        resourceId: prefixId(receivedCommandV1, commandId),
        attributes: { commandId },
      }),
  },
);
