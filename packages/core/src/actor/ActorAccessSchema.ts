import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as SchemaRepresentation from 'effect/SchemaRepresentation';

import type { ICommandOutcome } from '../contracts/CommandOutcomeSchema.ts';

import type { IAccessSchema } from './types.ts';
import { readRecorded } from './Unrecorded.ts';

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

/** A source release checks its recorded decision before handing it to replay. */
export const validateScheduledActorAccess = Effect.fn(
  'validateScheduledActorAccess',
)(function* (
  schema: IAccessSchema | undefined,
  decision: IActorAccess | undefined,
) {
  if (!decision) return yield* makeZerospinError('session-access-unavailable');
  if (decision._tag === 'ActorAccessDenied') return;
  if (!schema) {
    if (Object.keys(decision.access).length > 0) {
      return yield* makeZerospinError('admission-policy-invalid');
    }
    return;
  }
  yield* Schema.decodeUnknownEffect(Schema.toType(schema))(decision.access, {
    onExcessProperty: 'error',
  }).pipe(
    mapParseError({
      code: 'admission-policy-invalid',
      prefix: 'Invalid retained scheduled Actor access',
    }),
  );
});

/** Construct a guard Effect for each field in the receiving Actor declaration. */
export function guardAccess(
  schema: IAccessSchema | undefined,
  access: Readonly<Record<string, unknown>> | undefined,
) {
  if (!schema || !access) return {};
  // A declaration can own a field named __proto__.
  return {
    access: Object.fromEntries(
      Object.keys(schema.fields).map(name => [
        name,
        Effect.sync(() => {
          const value = Object.hasOwn(access, name) ? access[name] : undefined;
          return structuredClone(readRecorded(value));
        }),
      ]),
    ),
  };
}

// Only an authenticated original has a decision. A denial bypasses the entire program.
export function validOriginalAccess(command: {
  actorAccess?: IActorAccess;
  outcome: ICommandOutcome;
  operations: readonly unknown[];
}) {
  if (!('claims' in command) && !('schedule' in command))
    return command.actorAccess === undefined;
  if (!command.actorAccess) return false;
  return (
    command.actorAccess._tag === 'Authorized' ||
    (command.outcome._tag === 'Failure' &&
      command.outcome.failure.code === 'actor-access-denied' &&
      command.operations.length === 0)
  );
}
