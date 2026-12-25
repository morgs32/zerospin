import { ActorAccessSchema } from '@zerospin/core/actor/ActorAccessSchema';
import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { RetainedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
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

/** One authored order for model mutations, frozen commands and external descriptions. */
export const EvaluatedServiceOperationSchema = Schema.Union([
  CommandOperationSchema,
  Schema.Struct(Struct.omit(EncodedOperationSchema.fields, ['commandId'])),
  Schema.Struct({
    ...PreparedExternalOperationSchema.fields,
    operationName: Schema.Literal('external'),
  }),
]);

export type IEvaluatedServiceOperation =
  typeof EvaluatedServiceOperationSchema.Type;

/** Full admitted input and its immutable release-local evaluation. */
export const EvaluatedServiceCommandSchema =
  RetainedServiceCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        serviceIndex: Schema.Number.check(
          Schema.isInt(),
          Schema.isGreaterThan(0),
        ),
        payloadFailure: Schema.optionalKey(PublicFailureSchema),
        actorAccess: Schema.optionalKey(ActorAccessSchema),
        outcome: CommandOutcomeSchema,
        dispositionChainHash: Schema.String.check(
          Schema.isPattern(/^[a-f0-9]{64}$/u),
        ),
        operations: Schema.Array(EvaluatedServiceOperationSchema),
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

export type IEvaluatedServiceCommand =
  typeof EvaluatedServiceCommandSchema.Type;

/** Each delivery retains the complete evaluated command until acknowledged. */
export const evaluatedServiceCommandShape = {
  serviceIndex: primitives.integer({ primaryKey: true }),
  id: primitives.text(),
  ...commandProvenanceShape,
  commandName: primitives.text(),
  payload: primitives.text({ nullable: true }),
  contractVersion: primitives.integer(),
  serviceName: primitives.text(),
  serviceVersion: primitives.integer(),
  payloadFailure: primitives.json({
    schema: PublicFailureSchema,
    nullable: true,
  }),
  outcome: primitives.json({ schema: CommandOutcomeSchema }),
  dispositionChainHash: primitives.text(),
  operations: primitives.json({
    schema: Schema.Array(EvaluatedServiceOperationSchema),
  }),
};

export type IServiceCommandCheckpoint = {
  serviceIndex: number;
  id: string | null;
  dispositionChainHash: string;
};

/** Encode the complete admitted input with its release-local evaluation. */
export function encodeServiceEvaluatedCommandRow(
  command: IEvaluatedServiceCommand,
) {
  return {
    ...command,
    ...encodeCommandProvenance(command),
    actorAccess: command.actorAccess ?? null,
    payloadFailure: command.payloadFailure ?? null,
  };
}

/** Reconstruct one canonical variant and refuse contradictory nullable SQL provenance. */
export function decodeServiceCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  return Schema.decodeUnknownEffect(
    Schema.toType(RetainedServiceCommandSchema),
  )(commandInput(row), { onExcessProperty: 'error' });
}

/** Decode relational provenance before restoring the complete immutable evaluation. */
export function decodeServiceEvaluatedCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  return decodeServiceCommandRow(row).pipe(
    Effect.flatMap(command =>
      Schema.decodeUnknownEffect(Schema.toType(EvaluatedServiceCommandSchema))({
        ...command,
        serviceIndex: row.serviceIndex,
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
