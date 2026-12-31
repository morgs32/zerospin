import * as Schema from 'effect/Schema';

import { CommandOutcomeSchema } from './CommandOutcomeSchema.ts';

/** The complete private recipient and result owned by one actor publication. */
export const CommandRecipientSchema = Schema.Struct({
  nodeId: Schema.NonEmptyString,
  pushIndex: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
  ),
  sessionName: Schema.NonEmptyString,
  claims: Schema.Record(Schema.String, Schema.Unknown),
});
export const CommandResolutionSchema = Schema.Struct({
  ...CommandRecipientSchema.fields,
  outcome: CommandOutcomeSchema,
});
export type ICommandResolution = Schema.Schema.Type<
  typeof CommandResolutionSchema
>;
