import {
  EncodedContinuationPayloadSchema,
  FailedContinuationPayloadSchema,
} from '@zerospin/core/contracts/ContinuationPayloadSchema';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const CommandContinuationResponseSchema = Schema.NullOr(
  Schema.Union([
    Schema.Struct({
      ...EncodedContinuationPayloadSchema.fields,
      id: makeAbbreviationIdSchema('cmd'),
    }),
    Schema.Struct({
      ...FailedContinuationPayloadSchema.fields,
      id: makeAbbreviationIdSchema('cmd'),
    }),
  ]),
);
