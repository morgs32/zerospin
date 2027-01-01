import { makeShapeCodecs, PrimitiveKind } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { isEqual, mapValues } from 'es-toolkit';

import { emptyObjectCheck } from '../utils/emptyObjectCheck.ts';

import type { AuthenticationPolicySchema } from './AuthenticationPolicySchema.ts';
import { IdentityBindingsSchema } from './IdentityBindingsSchema.ts';
import type { IIdentityShape } from './makeIdentity.ts';

/** The connected protocol binds verified identity to the Aggregate Session. */
export function aggregateIdentityClaims<IDENTITY extends IIdentityShape>(
  identity: IDENTITY,
) {
  return Schema.Struct({
    aggregateId: Schema.String,
    identity: makeShapeCodecs(identity).portableCompleteCodec,
    identityBindings: IdentityBindingsSchema,
    projection: Schema.Record(Schema.String, Schema.String),
    expiresAt: Schema.optionalKey(Schema.Finite),
  });
}

export function actorIdentityClaims<IDENTITY extends IIdentityShape>(
  identity: IDENTITY,
) {
  return Schema.Struct({
    identity: makeShapeCodecs(identity).portableCompleteCodec,
    expiresAt: Schema.optionalKey(Schema.Finite),
  });
}

export function directActorFacts(authentication: { identity: IIdentityShape }) {
  const { identity } = authentication;
  const facts = actorIdentityClaims(identity);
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
}
