import {
  defineAggregateContract,
  makeAggregateContractRelease,
  modelId,
  primitives,
} from '@zerospin/sdk/browser';

import {
  messageAttachment,
  messageAttachmentV1,
} from '../models/messageAttachmentV1.ts';

export const finishAttachmentV1 = makeAggregateContractRelease(
  defineAggregateContract('finishAttachment'),
  {
    version: 1,
    payload: {
      attachmentId: modelId({ model: messageAttachment }),
      ready: primitives.boolean(),
    },
    operations: { setStatus: messageAttachmentV1.operations.update },
    program: ({ payload, operations }) =>
      operations.setStatus({
        resourceId: payload.attachmentId,
        attributes: { status: payload.ready ? 'ready' : 'failed' },
      }),
  },
);
