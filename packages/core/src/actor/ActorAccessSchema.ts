import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import type * as SchemaRepresentation from 'effect/SchemaRepresentation';
import { mapValues } from 'es-toolkit';

import type { IAccessSchema } from './types.ts';

function checkRefinement(check: SchemaRepresentation.Check): void {
  if (check._tag === 'FilterGroup') {
    check.checks.forEach(checkRefinement);
  } else if (!check.annotations?.toJsonSchema) {
    throw new Error(
      'Every accessSchema refinement must declare its JSON Schema',
    );
  }
}

function checkFields(node: SchemaRepresentation.Representation): void {
  if (node._tag === 'Reference') return;
  node.checks.forEach(checkRefinement);
  switch (node._tag) {
    case 'Objects':
      // Effect treats an empty Struct as any non-null value and retains extras.
      if (!node.propertySignatures.length && !node.indexSignatures.length) {
        throw new Error('accessSchema cannot contain an empty Struct');
      }
      node.propertySignatures.forEach(field => checkFields(field.type));
      node.indexSignatures.forEach(field => {
        checkFields(field.parameter);
        checkFields(field.type);
      });
      break;
    case 'Arrays':
      node.elements.forEach(element => checkFields(element.type));
      node.rest.forEach(checkFields);
      break;
    case 'Union':
      node.types.forEach(checkFields);
      break;
    case 'Suspend':
      checkFields(node.thunk);
      break;
    case 'Declaration':
      node.typeParameters.forEach(checkFields);
      break;
    case 'TemplateLiteral':
      node.parts.forEach(checkFields);
      break;
    default:
      break;
  }
}

/** A deployment must retain the checks that decide which facts can be recorded. */
export function validateAccessSchema(schema: IAccessSchema): void {
  const { representation, references } = Schema.toRepresentation(
    Schema.toType(schema),
  );
  checkFields(representation);
  Object.values(references).forEach(checkFields);
}

/** Original execution evidence stays separate from the admitted identity and claims. */
export const ActorAccessSchema = Schema.Union([
  Schema.Struct({
    _tag: Schema.Literal('Authorized'),
    access: Schema.JsonObject,
  }),
  Schema.Struct({ _tag: Schema.Literal('ActorAccessDenied') }),
]);
export type IActorAccess = typeof ActorAccessSchema.Type;

export function guardAccess(decision: IActorAccess | undefined) {
  return decision?._tag === 'Authorized'
    ? {
        access: mapValues(structuredClone(decision.access), value =>
          Effect.succeed(value),
        ),
      }
    : {};
}
