import { makeServiceContractExtension } from '@zerospin/core/contracts/makeServiceContractExtension';
import { prefixId } from '@zerospin/core/models/prefixId';
import { makeService } from '@zerospin/core/service/make/makeService';

import { recordServiceValueV2 } from './recordServiceValueV2.ts';
import { valueRecordV1 } from './valueRecordV1.ts';

export const historyV2 = makeService({
  definition: { name: 'history' },
  version: 2,
  models: { valueRecord: valueRecordV1 },
  extensions: {
    recordValue: makeServiceContractExtension(recordServiceValueV2, {
      models: {},
      operations: { record: valueRecordV1.operations.create },
      program: ({ commandId, operations, payload }) =>
        operations.record({
          resourceId: prefixId(valueRecordV1, commandId),
          attributes: { value: payload.value },
        }),
    }),
  },
  contracts: { recordValue: recordServiceValueV2 },
});
