import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import {
  RetainedAggregateCommandSchema,
  type IExternalOperationPosition,
} from '@zerospin/core/contracts/CommandSchema';
import { EncodedOperationSchema } from '@zerospin/core/contracts/encodeAppliedOperation';
import type { IAggregateCommand } from '@zerospin/core/contracts/types';
import { PublicFailureSchema } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import * as Tuple from 'effect/Tuple';

import { CommandOperationSchema } from '../commandOperations/commandOperation.js';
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

const AccessChanges = Schema.Array(
  Schema.Struct({
    actorName: Schema.NonEmptyString,
    userId: Schema.NonEmptyString,
    allowed: Schema.Boolean,
  }),
);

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
        outcome: CommandOutcomeSchema,
        dispositionChainHash: Schema.String.check(
          Schema.isPattern(/^[a-f0-9]{64}$/u),
        ),
        sessionAccessChanges: Schema.optionalKey(AccessChanges),
        operations: Schema.Array(EvaluatedAggregateOperationSchema),
      }),
    ),
  ).check(
    Schema.makeFilter(command =>
      (command.payload !== null && command.payloadFailure === undefined) ||
      (command.payload === null &&
        command.payloadFailure !== undefined &&
        command.outcome.result._tag === 'Failure' &&
        command.operations.length === 0)
        ? undefined
        : 'A command with a missing payload must retain a failure with no operations',
    ),
  );

export type IEvaluatedAggregateCommand =
  typeof EvaluatedAggregateCommandSchema.Type;

/** Each delivery retains the complete evaluated command until acknowledged. */
export const evaluatedAggregateCommandShape = {
  aggregateIndex: primitives.integer({ primaryKey: true }),
  id: primitives.text(),
  parentCommandId: primitives.text({ nullable: true }),
  operationIndex: primitives.integer({ nullable: true }),
  commandName: primitives.text(),
  payload: primitives.text({ nullable: true }),
  contractVersion: primitives.integer(),
  aggregateId: primitives.text(),
  aggregateName: primitives.text(),
  aggregateVersion: primitives.integer(),
  kind: primitives.enum({ values: ['actor', 'agent', 'system'] }),
  actorName: primitives.text({ nullable: true }),
  actorVersion: primitives.integer({ nullable: true }),
  claims: primitives.json({
    schema: Schema.Record(Schema.String, Schema.Unknown),
    nullable: true,
  }),
  agentName: primitives.text({ nullable: true }),
  agentVersion: primitives.integer({ nullable: true }),
  nodeId: primitives.text({ nullable: true }),
  sessionName: primitives.text({ nullable: true }),
  pushIndex: primitives.integer({ nullable: true }),
  payloadFailure: primitives.json({
    schema: PublicFailureSchema,
    nullable: true,
  }),
  outcome: primitives.json({ schema: CommandOutcomeSchema }),
  dispositionChainHash: primitives.text(),
  sessionAccessChanges: primitives.json({
    schema: AccessChanges,
    nullable: true,
  }),
  operations: primitives.json({
    schema: Schema.Array(EvaluatedAggregateOperationSchema),
  }),
};

/** Store each variant's provenance in scalar columns; non-applicable columns are SQL null. */
export function encodeAggregateCommandProvenance(
  command: IAggregateCommand & { externalOrigin?: IExternalOperationPosition },
) {
  return {
    kind: command.kind,
    parentCommandId: command.externalOrigin?.parentCommandId ?? null,
    operationIndex: command.externalOrigin?.operationIndex ?? null,
    actorName: command.kind === 'actor' ? command.actorName : null,
    actorVersion: command.kind === 'actor' ? command.actorVersion : null,
    claims: command.kind === 'actor' ? command.claims : null,
    agentName: command.kind === 'agent' ? command.agentName : null,
    agentVersion: command.kind === 'agent' ? command.agentVersion : null,
    nodeId: command.kind === 'actor' ? command.nodeId : null,
    sessionName: command.kind === 'actor' ? command.sessionName : null,
    pushIndex: command.kind === 'system' ? null : command.pushIndex,
  };
}

/** Encode the complete admitted input with its release-local evaluation. */
export function encodeAggregateEvaluatedCommandRow(
  command: IEvaluatedAggregateCommand,
) {
  return {
    ...command,
    ...encodeAggregateCommandProvenance(command),
    sessionAccessChanges: command.sessionAccessChanges ?? null,
    payloadFailure: command.payloadFailure ?? null,
  };
}

/** Reconstruct one canonical variant and refuse contradictory nullable SQL provenance. */
export function decodeAggregateCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  const {
    actorName,
    actorVersion,
    claims,
    agentName,
    agentVersion,
    nodeId,
    sessionName,
    pushIndex,
    parentCommandId,
    operationIndex,
    ...common
  } = row;
  const inactive =
    row.kind === 'actor'
      ? { agentName, agentVersion, parentCommandId, operationIndex }
      : row.kind === 'agent'
        ? {
            parentCommandId,
            operationIndex,
            actorName,
            actorVersion,
            claims,
            nodeId,
            sessionName,
          }
        : {
            actorName,
            actorVersion,
            claims,
            agentName,
            agentVersion,
            nodeId,
            sessionName,
            pushIndex,
          };
  const provenance =
    row.kind === 'actor'
      ? {
          actorName,
          actorVersion,
          claims,
          nodeId,
          sessionName,
          pushIndex,
        }
      : row.kind === 'agent'
        ? { agentName, agentVersion, pushIndex }
        : parentCommandId === null && operationIndex === null
          ? {}
          : { externalOrigin: { parentCommandId, operationIndex } };
  return Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Null))(
    inactive,
  ).pipe(
    Effect.flatMap(() =>
      Schema.decodeUnknownEffect(Schema.toType(RetainedAggregateCommandSchema))(
        {
          ...common,
          ...provenance,
        },
      ),
    ),
  );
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
        outcome: row.outcome,
        dispositionChainHash: row.dispositionChainHash,
        ...(row.sessionAccessChanges == null
          ? {}
          : { sessionAccessChanges: row.sessionAccessChanges }),
        operations: row.operations,
      }),
    ),
  );
}
