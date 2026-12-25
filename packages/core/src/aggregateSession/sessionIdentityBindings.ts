import { makeShapeCodecs } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual } from 'es-toolkit';

import { IdentityBindingsSchema } from '../identity/IdentityBindingsSchema.ts';
import type { IIdentityShape } from '../identity/makeIdentity.ts';
import { isIdentitySession } from '../identity/sameSessionIdentity.ts';

export const SessionIdentityClaimsSchema = Schema.Struct({
  aggregateId: Schema.String,
  projection: Schema.Record(Schema.String, Schema.String),
  identity: Schema.Record(Schema.String, Schema.Json),
  expiresAt: Schema.optionalKey(Schema.Finite),
  identityBindings: IdentityBindingsSchema,
}).check(
  Schema.makeFilter(({ identity, projection }) =>
    Object.keys(projection).every(key => projection[key] === identity[key]),
  ),
);

// Pending work retains its original view and deadline across a fresh open.
// Neither may substitute a different author or a different grant.
export function matchesAggregateOriginal(
  expected: Readonly<Record<string, unknown>>,
  original: Readonly<Record<string, unknown>>,
) {
  if (!isIdentitySession(expected)) return isEqual(expected, original);
  const verified = Schema.decodeUnknownOption(SessionIdentityClaimsSchema, {
    onExcessProperty: 'error',
  })(original);
  return (
    verified._tag === 'Some' &&
    verified.value.aggregateId === expected.aggregateId &&
    isEqual(verified.value.identity, expected.identity) &&
    isEqual(verified.value.identityBindings, expected.identityBindings)
  );
}

export const AggregateActorFactsSchema = Schema.Struct({
  ...SessionIdentityClaimsSchema.fields,
  claims: Schema.Record(Schema.String, Schema.Json),
});

export function aggregateSessionClaims<I extends IIdentityShape>(
  shape: I,
  bindings: typeof IdentityBindingsSchema.Type,
) {
  return Schema.Struct({
    ...SessionIdentityClaimsSchema.fields,
    identity: makeShapeCodecs(shape).portableCompleteCodec,
  }).check(
    Schema.makeFilter(({ identity, identityBindings, projection }) => {
      if (!isEqual(identityBindings, bindings)) return false;
      const values: Readonly<Record<string, unknown>> = identity;
      return Object.keys(projection).every(
        key => projection[key] === values[key],
      );
    }),
  );
}
