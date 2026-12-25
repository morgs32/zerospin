import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';
import { isEqual, omit } from 'es-toolkit';

import { IdentityBindingsSchema } from './IdentityBindingsSchema.ts';

const serviceIdentity = Schema.Struct({
  expiresAt: Schema.optionalKey(Schema.Finite),
  identity: Schema.Record(Schema.String, Schema.Unknown),
  identityBindings: IdentityBindingsSchema,
});
export function serviceSessionBinding(value: unknown) {
  return Schema.is(serviceIdentity)(value) && !('aggregateId' in value)
    ? omit(value, ['expiresAt'])
    : value;
}

/** Optional expected claims are a local comparison against server-admitted context. */
export function assertSessionClaims(expected: unknown, actual: unknown): void {
  if (
    expected !== undefined &&
    !isEqual(serviceSessionBinding(expected), serviceSessionBinding(actual))
  ) {
    throw makeZerospinError({
      code: 'session-claims-mismatch',
      message: 'Expected claims do not match admitted session claims',
    });
  }
}
