import * as Schema from 'effect/Schema';

export const ActorSocketReadinessSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('initializing') }),
  Schema.Struct({ type: Schema.Literal('ready') }),
  Schema.Struct({
    type: Schema.Literal('initialization-failed'),
    code: Schema.NonEmptyString,
  }),
]);

/** A confirmed revocation retires the session. A failed check leaves it retryable. */
export const actorSocketAccessCodes = {
  'session-access-expired': 4001,
  'session-access-revoked': 4003,
  'session-access-unavailable': 1011,
} as const;

export function isActorSocketAccessReason(
  reason: string,
): reason is keyof typeof actorSocketAccessCodes {
  return Object.hasOwn(actorSocketAccessCodes, reason);
}
