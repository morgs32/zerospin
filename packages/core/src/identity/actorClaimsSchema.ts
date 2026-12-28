import { makeShapeCodecs, PrimitiveKind } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import * as SchemaAST from 'effect/SchemaAST';
import { isEqual, mapValues } from 'es-toolkit';

import { emptyObjectCheck } from '../utils/emptyObjectCheck.ts';

import type { AuthenticationPolicySchema } from './AuthenticationPolicySchema.ts';
import { IdentityBindingsSchema } from './IdentityBindingsSchema.ts';
import type { IIdentityShape } from './makeIdentity.ts';
import type { IClaimsSchema } from './types.ts';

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

export function actorIdentityClaims<
  IDENTITY extends IIdentityShape,
  EXTRA extends IClaimsSchema,
>(identity: IDENTITY, claims: EXTRA) {
  return Schema.Struct({
    identity: makeShapeCodecs(identity).portableCompleteCodec,
    claims,
    expiresAt: Schema.optionalKey(Schema.Finite),
  });
}

/** An empty Struct in Effect accepts any non-null value. A direct assertion must contain exactly the declared claims. */
export function directActorFacts(authentication: {
  identity: IIdentityShape;
  claimsSchema?: IClaimsSchema;
}) {
  const { identity, claimsSchema = Schema.Struct({}) } = authentication;
  const claims = Object.keys(claimsSchema.fields).length
    ? claimsSchema
    : claimsSchema.check(emptyObjectCheck);
  const facts = actorIdentityClaims(identity, claims);
  if (Object.keys(identity).length) return facts;
  return Schema.Struct({
    ...facts.fields,
    identity: facts.fields.identity.check(emptyObjectCheck),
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

// Compiling a model ID creates a fresh prefix check. Compare the declared
// identity fields before compilation so equal IDs keep their meaning.
export function assertInheritedActorPolicy(
  before: typeof AuthenticationPolicySchema.Type,
  after: typeof AuthenticationPolicySchema.Type,
): void {
  mapValues(before.identity, (field, name) => {
    if (!isEqual(field, after.identity[name])) {
      throw new Error(
        `Inherited Actor policy requires its original identity field ${name}`,
      );
    }
  });
  const previous = before.claimsSchema;
  if (!previous || previous === after.claimsSchema) return;
  const next: IClaimsSchema = after.claimsSchema ?? Schema.Struct({});
  if (
    previous.ast.checks !== undefined &&
    !isEqual(previous.ast.checks, next.ast.checks)
  ) {
    throw new Error(
      'Inherited Actor policy requires its original claims checks',
    );
  }
  mapValues(previous.fields, (field, name) => {
    const replacement = next.fields[name];
    if (
      replacement === undefined ||
      !isEqual(SchemaAST.toType(field.ast), SchemaAST.toType(replacement.ast))
    ) {
      throw new Error(
        `Inherited Actor policy requires its original claim ${name}`,
      );
    }
  });
}
