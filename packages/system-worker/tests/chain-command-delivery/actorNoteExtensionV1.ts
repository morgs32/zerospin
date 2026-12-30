import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { prefixId } from '@zerospin/core/models/prefixId';

import { actorNoteV1 } from './actorNoteV1.ts';
import { recordActorNote } from './recordActorNoteV1.ts';

export const actorNoteExtensionV1 = makeAggregateContractExtension(
  recordActorNote,
  {
    models: {},
    operations: { record: actorNoteV1.operations.create },
    program: ({ commandId, operations, payload }) => {
      if (payload.note === 'throw')
        throw new Error('Actor note program failed');
      return operations.record({
        resourceId: prefixId(actorNoteV1, commandId),
        attributes: { note: payload.note },
      });
    },
  },
);
