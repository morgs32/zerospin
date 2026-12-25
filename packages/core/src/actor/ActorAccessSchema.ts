import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

/** Original execution evidence stays separate from the admitted identity and claims. */
export const ActorAccessSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Authorized'),
    access: Schema.JsonObject,
  }),
  Schema.Struct({ _tag: Schema.Literal('ActorAccessDenied') }),
]);
export type IActorAccess = typeof ActorAccessSchema.Type;

export function guardAccess(decision: IActorAccess | undefined) {
  return decision?._tag === 'Authorized'
    ? {
        access: mapValues(structuredClone(decision.access), value =>
          Effect.succeed(value),
        ),
      }
    : {};
}
