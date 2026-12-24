import * as Schema from 'effect/Schema';

import { isIdentityField } from './makeIdentity.ts';
import type { IClaimsSchema } from './types.ts';

export const AuthenticationPolicySchema = Schema.Struct({
  credentialsSchema: Schema.declare(
    (value: unknown): value is Schema.Codec<unknown, unknown> =>
      Schema.isSchema(value),
  ),
  claimsSchema: Schema.optionalKey(
    Schema.declare(
      (value: unknown): value is IClaimsSchema =>
        Schema.isSchema(value) &&
        'fields' in value &&
        value.ast._tag === 'Objects',
    ),
  ),
  authenticate: Schema.declare(
    (value: unknown): value is (...args: never[]) => unknown =>
      typeof value === 'function',
  ),
});

export const AggregateAuthenticationPolicySchema = Schema.Struct({
  ...AuthenticationPolicySchema.fields,
  identity: Schema.optionalKey(
    Schema.Record(
      Schema.NonEmptyString,
      Schema.declare(isIdentityField, {
        expected: 'An identity field from makeIdentity',
      }),
    ).check(Schema.isMinProperties(1)),
  ),
});
