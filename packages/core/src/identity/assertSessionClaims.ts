import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';
import { isEqual, omit } from 'es-toolkit';

import { IdentityBindingsSchema } from './IdentityBindingsSchema.ts';

export const ServiceSessionIdentitySchema = Schema.Struct({
  expiresAt: Schema.optionalKey(Schema.Finite),
  identity: Schema.Record(Schema.String, Schema.Json),
  identityBindings: IdentityBindingsSchema,
});
/** Both Node families require exactly the public fields and grants of their Session lock. */
export function matchesSessionLock(
  verified: typeof ServiceSessionIdentitySchema.Type,
  lock: Pick<
    typeof ServiceSessionIdentitySchema.Type,
    'identity' | 'identityBindings'
  >,
) {
  return (
    isEqual(verified.identityBindings, lock.identityBindings) &&
    isEqual(
      Object.keys(verified.identity).sort(),
      Object.keys(lock.identity).sort(),
    )
  );
}

export function serviceSessionBinding(value: unknown) {
  return Schema.is(ServiceSessionIdentitySchema)(value) &&
    !('aggregateId' in value)
    ? omit(value, ['expiresAt'])
    : value;
}

export function sameServiceSessionBinding(
  left: unknown,
  right: unknown,
): boolean {
  return isEqual(serviceSessionBinding(left), serviceSessionBinding(right));
}

/** Optional expected claims are a local comparison against server-admitted context. */
export function assertSessionClaims(expected: unknown, actual: unknown): void {
  if (expected !== undefined && !sameServiceSessionBinding(expected, actual)) {
    throw makeZerospinError({
      code: 'session-claims-mismatch',
      message: 'Expected claims do not match admitted session claims',
    });
  }
}
