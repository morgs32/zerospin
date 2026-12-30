import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as SchemaGetter from 'effect/SchemaGetter';

import { codecObservationV1 } from './codecObservationV1.ts';

export const codecCounts = { encodes: 0, decodes: 0 };
const contentCodec = Schema.String.pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform(value => {
      codecCounts.decodes++;
      return `${value}!`;
    }),
    encode: SchemaGetter.transform(value => {
      codecCounts.encodes++;
      return value.slice(0, -1);
    }),
  }),
);
export const observeCodec = makeContract({
  definition: defineAggregateContract('observeCodec'),
  version: 1,
  payload: { content: primitives.json({ schema: contentCodec }) },
  guard: Effect.fn(function* ({ payload }) {
    if (
      codecCounts.encodes !== 0 ||
      codecCounts.decodes !== 1 ||
      payload.content !== 'value!'
    ) {
      return yield* Effect.die(
        new Error('Decoded source codec was evaluated again'),
      );
    }
  }),
  operations: { create: codecObservationV1.operations.create },
  program: ({ payload, operations }) =>
    operations.create({
      resourceId: 'cod_observed',
      attributes: { content: payload.content },
    }),
});
