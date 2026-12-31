import { ActorAccessSchema } from '@zerospin/core/actor/ActorAccessSchema';
import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import {
  EncodedServiceCommandSchema,
  serviceContinuationPosition,
} from '@zerospin/core/contracts/CommandSchema';
import { EncodedOperationSchema } from '@zerospin/core/contracts/encodeOperation';
import { AdmittedServiceSubscriptionCommandSchema } from '@zerospin/core/contracts/subscriptionCommand';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import * as Tuple from 'effect/Tuple';

import { CommandOperationSchema } from '../commandOperations/commandOperation.js';
import {
  commandOutcomeShape,
  decodeFinalCommandOutcomeRow,
} from '../commandOutcomeStorage.js';
import {
  commandInput,
  commandProvenanceShape,
  encodeCommandProvenance,
  subscriptionInput,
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
export const EvaluatedServiceCommandSchema = Schema.Union([
  ...EncodedServiceCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        serviceIndex: Schema.Int.check(Schema.isGreaterThan(0)),
        actorAccess: Schema.optionalKey(ActorAccessSchema),
      }),
    ),
  ).members,
  ...AdmittedServiceSubscriptionCommandSchema.members,
])
  .mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        outcome: CommandOutcomeSchema,
        dispositionChainHash: Schema.String.check(
          Schema.isPattern(/^[a-f0-9]{64}$/u),
        ),
        operations: Schema.Array(EvaluatedServiceOperationSchema),
      }),
    ),
  )
  .check(
    Schema.makeFilter(
      command =>
        command.origin !== 'subscription' ||
        (Schema.is(Schema.toType(AdmittedServiceSubscriptionCommandSchema))(
          command,
        ) &&
          command.outcome._tag === 'Success' &&
          command.outcome.success === null &&
          command.outcome.finalizedAt.getTime() ===
            command.admittedAt.getTime() &&
          command.operations.every(
            op =>
              op.operationName !== 'command' && op.operationName !== 'external',
          )),
    ),
    serviceContinuationPosition,
    Schema.makeFilter(
      command =>
        command.origin !== 'continuation' ||
        command.operations.every(
          operation =>
            operation.operationName !== 'command' &&
            operation.operationName !== 'external',
        ) ||
        'A continuation can only change local models',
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
  payload: primitives.text(),
  contractVersion: primitives.integer(),
  serviceName: primitives.text(),
  serviceVersion: primitives.integer({ nullable: true }),
  ...commandOutcomeShape,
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
  const { outcome, ...admitted } = command;
  return {
    ...admitted,
    ...encodeCommandOutcomeColumns(outcome),
    ...encodeCommandProvenance(command),
    actorAccess:
      command.origin === 'subscription' ? null : (command.actorAccess ?? null),
    serviceVersion:
      command.origin === 'subscription' ? null : command.serviceVersion,
    payload:
      command.origin === 'subscription'
        ? JSON.stringify(command.payload)
        : command.payload,
  };
}

/** Reconstruct one canonical variant and refuse contradictory nullable SQL provenance. */
export function decodeServiceCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  return Schema.decodeUnknownEffect(Schema.toType(EncodedServiceCommandSchema))(
    commandInput(row),
    { onExcessProperty: 'error' },
  );
}

/** Decode relational provenance before restoring the complete immutable evaluation. */
export function decodeServiceEvaluatedCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  if (row.origin === 'subscription') {
    return Schema.decodeUnknownEffect(AdmittedServiceSubscriptionCommandSchema)(
      subscriptionInput(row),
      { onExcessProperty: 'error' },
    ).pipe(
      Effect.flatMap(command =>
        Effect.map(decodeFinalCommandOutcomeRow(row), outcome => ({
          command,
          outcome,
        })),
      ),
      Effect.flatMap(({ command, outcome }) =>
        Schema.decodeUnknownEffect(
          Schema.toType(EvaluatedServiceCommandSchema),
        )(
          {
            ...command,
            outcome,
            dispositionChainHash: row.dispositionChainHash,
            operations: row.operations,
          },
          { onExcessProperty: 'error' },
        ),
      ),
    );
  }
  return decodeServiceCommandRow(row).pipe(
    Effect.flatMap(command =>
      Effect.map(decodeFinalCommandOutcomeRow(row), outcome => ({
        command,
        outcome,
      })),
    ),
    Effect.flatMap(({ command, outcome }) =>
      Schema.decodeUnknownEffect(Schema.toType(EvaluatedServiceCommandSchema))({
        ...command,
        serviceIndex: row.serviceIndex,
        ...(row.actorAccess === null ? {} : { actorAccess: row.actorAccess }),
        outcome,
        dispositionChainHash: row.dispositionChainHash,
        operations: row.operations,
      }),
    ),
  );
}
