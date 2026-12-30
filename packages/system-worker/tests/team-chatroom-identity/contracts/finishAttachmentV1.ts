import { defineAggregateContract } from '@zerospin/sdk';
import { makeContinuation } from '@zerospin/sdk/server';

import { messageAttachmentV1 } from '../models/messageAttachmentV1.ts';

import { copyAttachmentDefinitionV1 } from './copyAttachmentDefinitionV1.ts';

export const finishAttachmentV1 = makeContinuation({
  definition: defineAggregateContract('finishAttachment'),
  version: 1,
  continues: copyAttachmentDefinitionV1,
  models: {},
  operations: { setStatus: messageAttachmentV1.operations.update },
  program: props => {
    const { payload, outcome, operations } = props;
    return operations.setStatus({
      resourceId: payload.attachmentId,
      attributes: {
        status: outcome._tag === 'Success' ? outcome.success : 'failed',
      },
    });
  },
});
