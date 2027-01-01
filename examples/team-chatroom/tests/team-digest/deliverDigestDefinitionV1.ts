import { defineAggregateExternalContract, primitives } from '@zerospin/sdk';
import * as Schema from 'effect/Schema';

export const deliverDigestDefinitionV1 = defineAggregateExternalContract({
  name: 'deliverDigest',
  version: 1,
  payload: {
    recipientId: primitives.text(),
    throughIndex: primitives.integer(),
    flavor: primitives.text(),
  },
  response: Schema.Literal('delivered'),
});
