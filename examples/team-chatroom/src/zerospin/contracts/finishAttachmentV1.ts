import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { modelId } from '@zerospin/core/models/modelId';
import { primitives } from '@zerospin/shapes';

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
