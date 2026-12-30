import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

const decodeInput = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.JsonObject),
);

export const EncodedContinuationPayloadSchema = Schema.Struct({
  commandName: Schema.NonEmptyString,
  contractVersion: VersionSchema,
  payload: Schema.String.check(
    Schema.makeFilter(
      payload =>
        Option.isSome(decodeInput(payload)) ||
        'Expected a frozen continuation input object',
    ),
  ),
});
