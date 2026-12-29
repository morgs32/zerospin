import { type IResult, PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';

/** Replay and delivery preserve the original result and its finalization time. */
export type ICommandOutcome<
  S = typeof Schema.Json.Type,
  F = typeof PublicFailureSchema.Type,
> = IResult<S, F> & { readonly finalizedAt: Date };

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
