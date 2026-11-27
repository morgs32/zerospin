import * as Schema from 'effect/Schema';

export const ActorSocketReadinessSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('initializing') }),
  Schema.Struct({ type: Schema.Literal('ready') }),
  Schema.Struct({
    type: Schema.Literal('initialization-failed'),
    code: Schema.NonEmptyString,
  }),
]);
