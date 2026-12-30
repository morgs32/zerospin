import { ActorAccessSchema } from '@zerospin/core/actor/ActorAccessSchema';
import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { RetainedAggregateCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { EncodedOperationSchema } from '@zerospin/core/contracts/encodeAppliedOperation';
import { PublicFailureSchema } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import * as Tuple from 'effect/Tuple';

import { CommandOperationSchema } from '../commandOperations/commandOperation.js';
import {
  commandInput,
  commandProvenanceShape,
  encodeCommandProvenance,
} from '../commandProvenance.js';
import { PreparedExternalOperationSchema } from '../externalOperations/externalOperation.js';

/** Model mutations, frozen command deliveries and external invocations retain one authored order. */
export const EvaluatedAggregateOperationSchema = Schema.Union([
  CommandOperationSchema,
  Schema.Struct(Struct.omit(EncodedOperationSchema.fields, ['commandId'])),
  Schema.Struct({
    ...PreparedExternalOperationSchema.fields,
    operationName: Schema.Literal('external'),
  }),
]);

export type IEvaluatedAggregateOperation =
  typeof EvaluatedAggregateOperationSchema.Type;

/** Full admitted input and its immutable release-local evaluation. */
export const EvaluatedAggregateCommandSchema =
  RetainedAggregateCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        aggregateIndex: Schema.Number.check(
          Schema.isInt(),
          Schema.isGreaterThan(0),
        ),
        payloadFailure: Schema.optionalKey(PublicFailureSchema),
        actorAccess: Schema.optionalKey(ActorAccessSchema),
        outcome: CommandOutcomeSchema,
        dispositionChainHash: Schema.String.check(
          Schema.isPattern(/^[a-f0-9]{64}$/u),
        ),
        operations: Schema.Array(EvaluatedAggregateOperationSchema),
      }),
    ),
  ).check(
    Schema.makeFilter(command =>
      (command.payload !== null && command.payloadFailure === undefined) ||
      (command.payload === null &&
        command.payloadFailure !== undefined &&
        command.outcome._tag === 'Failure' &&
        command.operations.length === 0)
        ? undefined
        : 'A command with a missing payload must retain a failure with no operations',
    ),
  );

export type IEvaluatedAggregateCommand =
  typeof EvaluatedAggregateCommandSchema.Type;

const isActorIdentity = Schema.is(
  Schema.JsonObject.check(Schema.isMinProperties(1)),
);

export function hasInvalidActorIdentity(command: IEvaluatedAggregateCommand) {
  return 'claims' in command && !isActorIdentity(command.claims.identity);
}

/** A replay belongs to the release's history. Only the original resolves a Node push. */
export function originalSessionPush(
  command: IEvaluatedAggregateCommand,
  aggregateVersion: number,
) {
  return command.kind === 'actor' &&
    command.origin === 'session' &&
    command.aggregateVersion === aggregateVersion
    ? command
    : null;
}

/** Each delivery retains the complete evaluated command until acknowledged. */
export const evaluatedAggregateCommandShape = {
  aggregateIndex: primitives.integer({ primaryKey: true }),
  id: primitives.text(),
  ...commandProvenanceShape,
  commandName: primitives.text(),
  payload: primitives.text({ nullable: true }),
  contractVersion: primitives.integer(),
  aggregateId: primitives.text(),
  aggregateName: primitives.text(),
  aggregateVersion: primitives.integer(),
  payloadFailure: primitives.json({
    schema: PublicFailureSchema,
    nullable: true,
  }),
  outcome: primitives.json({ schema: CommandOutcomeSchema }),
  dispositionChainHash: primitives.text(),
  operations: primitives.json({
    schema: Schema.Array(EvaluatedAggregateOperationSchema),
  }),
};

/** Encode the complete admitted input with its release-local evaluation. */
export function encodeAggregateEvaluatedCommandRow(
  command: IEvaluatedAggregateCommand,
) {
  return {
    ...command,
    ...encodeCommandProvenance(command),
    actorAccess: command.actorAccess ?? null,
    payloadFailure: command.payloadFailure ?? null,
  };
}

/** Reconstruct one canonical variant and refuse contradictory nullable SQL provenance. */
export function decodeAggregateCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  return Schema.decodeUnknownEffect(
    Schema.toType(RetainedAggregateCommandSchema),
  )(commandInput(row), { onExcessProperty: 'error' });
}

/** Decode relational provenance before restoring the complete immutable evaluation. */
export function decodeAggregateEvaluatedCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  return decodeAggregateCommandRow(row).pipe(
    Effect.flatMap(command =>
      Schema.decodeUnknownEffect(
        Schema.toType(EvaluatedAggregateCommandSchema),
      )({
        ...command,
        aggregateIndex: row.aggregateIndex,
        ...(row.payloadFailure === null
          ? {}
          : { payloadFailure: row.payloadFailure }),
        ...(row.actorAccess === null ? {} : { actorAccess: row.actorAccess }),
        outcome: row.outcome,
        dispositionChainHash: row.dispositionChainHash,
        operations: row.operations,
      }),
    ),
  );
}
