import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as SchemaRepresentation from 'effect/SchemaRepresentation';
import { mapValues } from 'es-toolkit';

import type { ICommandOutcome } from '../contracts/CommandOutcomeSchema.ts';

import type { IAccessSchema } from './types.ts';

function checkRefinement(check: SchemaRepresentation.Check): void {
  if (check._tag === 'FilterGroup') {
    check.checks.forEach(checkRefinement);
  } else if (!check.representation) {
    throw new Error(
      'Every accessSchema refinement must have a serializable representation',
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
export function serializeAccessSchema(schema: IAccessSchema) {
  const document = Schema.toRepresentation(Schema.toType(schema));
  checkFields(document.representation);
  Object.values(document.references).forEach(checkFields);
  return SchemaRepresentation.toJson(document);
}

export const AccessDeclarationSchema = Schema.Json.check(
  Schema.makeFilter(value => {
    try {
      const { representation, references } =
        SchemaRepresentation.fromJson(value);
      if (representation._tag !== 'Objects') {
        return 'Expected Actor access fields';
      }
      checkFields(representation);
      Object.values(references).forEach(checkFields);
      return true;
    } catch {
      return 'Invalid Actor access schema';
    }
  }),
);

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

// Only an authenticated original has a decision. A denial bypasses the entire program.
export function validOriginalAccess(command: {
  actorAccess?: IActorAccess;
  outcome: ICommandOutcome;
  operations: readonly unknown[];
}) {
  if (!('claims' in command)) return command.actorAccess === undefined;
  if (!command.actorAccess) return false;
  return (
    command.actorAccess._tag === 'Authorized' ||
    (command.outcome._tag === 'Failure' &&
      command.outcome.failure.code === 'actor-access-denied' &&
      command.operations.length === 0)
  );
}
