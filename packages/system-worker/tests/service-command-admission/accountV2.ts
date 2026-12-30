import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { prefixId } from '@zerospin/core/models/prefixId';

import { recordAggregateValueV3 } from './recordAggregateValueV3.ts';
import { valueRecordV1 } from './valueRecordV1.ts';

export const accountV2 = makeAggregate({
  definition: { name: 'account' },
  actors: {},
  version: 2,
  contracts: { recordValue: recordAggregateValueV3 },
  models: { valueRecord: valueRecordV1 },
  extensions: {
    recordValue: makeAggregateContractExtension(recordAggregateValueV3, {
      models: {},
      operations: { record: valueRecordV1.operations.create },
      program: ({ commandId, operations, payload }) =>
        operations.record({
          resourceId: prefixId(valueRecordV1, commandId),
          attributes: { value: payload.value },
        }),
    }),
  },
});
