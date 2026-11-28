import * as Schema from 'effect/Schema';
import * as SchemaAST from 'effect/SchemaAST';
import { isEqual } from 'es-toolkit';

import type { IClaimsSchema } from './types.ts';

export const serviceActorClaimsSchema = Schema.Struct({
  userId: Schema.String,
});
export const aggregateActorClaimsSchema = Schema.Struct({
  ...serviceActorClaimsSchema.fields,
  aggregateId: Schema.String,
});

/** Add the owner family's required claims, preserving checks on extra fields. */
export function completeActorClaims(
  required: IClaimsSchema,
  extra?: IClaimsSchema,
) {
  if (extra === undefined) return required;
  for (const name of Object.keys(required.fields)) {
    if (Object.hasOwn(extra.fields, name)) {
      throw new Error(
        `Actor authentication already supplies the required claim ${name}`,
      );
    }
  }
  return extra.mapFields(fields => ({ ...required.fields, ...fields }), {
    unsafePreserveChecks: true,
  });
}

/** An inherited callback must still receive each decoded field with its original meaning. */
export function assertInheritedActorClaims(
  previous: IClaimsSchema,
  next: IClaimsSchema,
): void {
  if (
    previous.ast.checks !== undefined &&
    !isEqual(previous.ast.checks, next.ast.checks)
  ) {
    throw new Error(
      'Inherited Actor policy requires its original claims checks',
    );
  }
  for (const name of Object.keys(previous.fields)) {
    const before = previous.fields[name];
    const after = next.fields[name];
    if (
      before === undefined ||
      after === undefined ||
      !isEqual(SchemaAST.toType(before.ast), SchemaAST.toType(after.ast))
    ) {
      throw new Error(
        `Inherited Actor policy requires its original claim ${name}`,
      );
    }
  }
}
