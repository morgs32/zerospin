import * as Schema from 'effect/Schema';

import { isIdentityField } from './makeIdentity.ts';

export const IdentityShapeSchema = Schema.Record(
  Schema.NonEmptyString,
  Schema.declare(isIdentityField, {
    expected: 'An identity field from makeIdentity',
  }),
).check(Schema.isMinProperties(1));

export const AuthenticationPolicySchema = Schema.Struct({
  identity: IdentityShapeSchema,
  credentialsSchema: Schema.declare(
    (value: unknown): value is Schema.Codec<unknown, unknown> =>
      Schema.isSchema(value),
  ),
  authenticate: Schema.declare(
    (value: unknown): value is (...args: never[]) => unknown =>
      typeof value === 'function',
  ),
});
