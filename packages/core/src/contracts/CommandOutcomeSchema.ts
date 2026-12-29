import { type IResult, PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';

/** Replay and delivery preserve the original result and its finalization time. */
export type ICommandOutcome<
  SUCCESS = typeof Schema.Json.Type,
  FAILURE = typeof PublicFailureSchema.Type,
> = IResult<SUCCESS, FAILURE> & { readonly finalizedAt: Date };

export const CommandOutcomeSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Success'),
    success: Schema.Json,
    finalizedAt: Schema.DateFromString,
  }),
  Schema.Struct({
    _tag: Schema.Literal('Failure'),
    failure: PublicFailureSchema,
    finalizedAt: Schema.DateFromString,
  }),
]) satisfies Schema.Codec<ICommandOutcome, unknown>;
