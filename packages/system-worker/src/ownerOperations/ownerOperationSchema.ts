import {
  EncodedContinuationPayloadSchema,
  FailedContinuationPayloadSchema,
} from '@zerospin/core/contracts/ContinuationPayloadSchema';
import * as Schema from 'effect/Schema';

export const CommandContinuationResponseSchema = Schema.NullOr(
  Schema.Union([
    EncodedContinuationPayloadSchema,
    FailedContinuationPayloadSchema,
  ]),
);
