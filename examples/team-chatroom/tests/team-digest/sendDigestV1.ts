import { defineAggregateContract, makeContract } from '@zerospin/sdk';

import { deliverDigestDefinitionV1 } from './deliverDigestDefinitionV1.ts';

export const sendDigestV1 = makeContract({
  definition: defineAggregateContract('sendDigest'),
  version: 1,
  payload: deliverDigestDefinitionV1.payload,
  models: {},
  operations: { deliverDigest: deliverDigestDefinitionV1.externalOperation },
  program: ({ payload, operations }) => operations.deliverDigest({ payload }),
});
