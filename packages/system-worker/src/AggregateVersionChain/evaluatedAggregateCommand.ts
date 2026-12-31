import { ActorAccessSchema } from '@zerospin/core/actor/ActorAccessSchema';
import { encodeCommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import {
  aggregateContinuationPosition,
  EncodedAggregateCommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { EncodedOperationSchema } from '@zerospin/core/contracts/encodeOperation';
import { AdmittedAggregateSubscriptionCommandSchema } from '@zerospin/core/contracts/subscriptionCommand';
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
export const EvaluatedAggregateCommandSchema = Schema.Union([
  ...EncodedAggregateCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        aggregateIndex: Schema.Int.check(Schema.isGreaterThan(0)),
        actorAccess: Schema.optionalKey(ActorAccessSchema),
      }),
    ),
  ).members,
  ...AdmittedAggregateSubscriptionCommandSchema.members,
])
  .mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        outcome: CommandOutcomeSchema,
        dispositionChainHash: Schema.String.check(
          Schema.isPattern(/^[a-f0-9]{64}$/u),
        ),
        operations: Schema.Array(EvaluatedAggregateOperationSchema),
      }),
    ),
  )
  .check(
    Schema.makeFilter(
      command =>
        command.origin !== 'subscription' ||
        (Schema.is(Schema.toType(AdmittedAggregateSubscriptionCommandSchema))(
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
    aggregateContinuationPosition,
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
  return command.origin === 'session' &&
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
  payload: primitives.text(),
  contractVersion: primitives.integer(),
  aggregateId: primitives.text(),
  aggregateName: primitives.text(),
  aggregateVersion: primitives.integer({ nullable: true }),
  ...commandOutcomeShape,
  dispositionChainHash: primitives.text(),
  operations: primitives.json({
    schema: Schema.Array(EvaluatedAggregateOperationSchema),
  }),
};

/** Encode the complete admitted input with its release-local evaluation. */
export function encodeAggregateEvaluatedCommandRow(
  command: IEvaluatedAggregateCommand,
) {
  const { outcome, ...admitted } = command;
  return {
    ...admitted,
    ...encodeCommandOutcomeColumns(outcome),
    ...encodeCommandProvenance(command),
    actorAccess:
      command.origin === 'subscription' ? null : (command.actorAccess ?? null),
    aggregateVersion:
      command.origin === 'subscription' ? null : command.aggregateVersion,
    payload:
      command.origin === 'subscription'
        ? JSON.stringify(command.payload)
        : command.payload,
  };
}

/** Reconstruct one canonical variant and refuse contradictory nullable SQL provenance. */
export function decodeAggregateCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  return Schema.decodeUnknownEffect(
    Schema.toType(EncodedAggregateCommandSchema),
  )(commandInput(row), { onExcessProperty: 'error' });
}

/** Decode relational provenance before restoring the complete immutable evaluation. */
export function decodeAggregateEvaluatedCommandRow(
  row: Readonly<Record<string, unknown>>,
) {
  if (row.origin === 'subscription') {
    return Schema.decodeUnknownEffect(
      AdmittedAggregateSubscriptionCommandSchema,
    )(subscriptionInput(row), { onExcessProperty: 'error' }).pipe(
      Effect.flatMap(command =>
        Effect.map(decodeFinalCommandOutcomeRow(row), outcome => ({
          command,
          outcome,
        })),
      ),
      Effect.flatMap(({ command, outcome }) =>
        Schema.decodeUnknownEffect(
          Schema.toType(EvaluatedAggregateCommandSchema),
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
  return decodeAggregateCommandRow(row).pipe(
    Effect.flatMap(command =>
      Effect.map(decodeFinalCommandOutcomeRow(row), outcome => ({
        command,
        outcome,
      })),
    ),
    Effect.flatMap(({ command, outcome }) =>
      Schema.decodeUnknownEffect(
        Schema.toType(EvaluatedAggregateCommandSchema),
      )({
        ...command,
        aggregateIndex: row.aggregateIndex,
        ...(row.actorAccess === null ? {} : { actorAccess: row.actorAccess }),
        outcome,
        dispositionChainHash: row.dispositionChainHash,
        operations: row.operations,
      }),
    ),
  );
}
