import { makeShapeCodecs, PrimitiveKind } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import * as SchemaAST from 'effect/SchemaAST';
import { isEqual, mapValues } from 'es-toolkit';

import { IdentityBindingsSchema } from './IdentityBindingsSchema.ts';
import type { IIdentityShape } from './makeIdentity.ts';
import type { IClaimsSchema } from './types.ts';

export const serviceActorClaimsSchema = Schema.Struct({
  userId: Schema.String,
});
export const aggregateActorClaimsSchema = Schema.Struct({
  ...serviceActorClaimsSchema.fields,
  aggregateId: Schema.String,
});

/** The connected protocol encodes identity independently of mutable policy claims. */
export function aggregateIdentityClaims<
  IDENTITY extends IIdentityShape,
  EXTRA extends IClaimsSchema,
>(identity: IDENTITY, claims: EXTRA) {
  return Schema.Struct({
    aggregateId: Schema.String,
    identity: makeShapeCodecs(identity).portableCompleteCodec,
    claims,
    identityBindings: IdentityBindingsSchema,
    projection: Schema.Record(Schema.String, Schema.String),
    expiresAt: Schema.optionalKey(Schema.Finite),
  });
}

export function serviceIdentityClaims<
  IDENTITY extends IIdentityShape,
  EXTRA extends IClaimsSchema,
>(identity: IDENTITY, claims: EXTRA) {
  return Schema.Struct({
    identity: makeShapeCodecs(identity).portableCompleteCodec,
    claims,
    expiresAt: Schema.optionalKey(Schema.Finite),
  });
}

export function isSelectionField(kind: PrimitiveKind) {
  return (
    kind === PrimitiveKind.Text ||
    kind === PrimitiveKind.Id ||
    kind === PrimitiveKind.Enum ||
    kind === PrimitiveKind.Cursor
  );
}

export function selectionFields(
  identity: IIdentityShape,
  address: Readonly<Record<string, typeof Schema.String>>,
) {
  const fields: Record<string, typeof Schema.String> = { ...address };
  mapValues(identity, (field, name) => {
    if (Object.hasOwn(address, name)) {
      throw new Error(`Ambiguous selection identity field ${name}`);
    }
    if (isSelectionField(field.kind)) {
      fields[name] = Schema.String;
    }
  });
  return Schema.Struct(fields);
}

function isStruct(schema: Schema.Top): schema is IClaimsSchema {
  return 'fields' in schema && schema.ast._tag === 'Objects';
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
      before &&
      after &&
      (name === 'identity' || name === 'claims') &&
      isStruct(before) &&
      isStruct(after)
    ) {
      assertInheritedActorClaims(before, after);
      continue;
    }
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
