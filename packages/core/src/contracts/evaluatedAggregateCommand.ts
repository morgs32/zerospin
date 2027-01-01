import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import * as Tuple from 'effect/Tuple';

import { ActorAccessSchema } from '../actor/ActorAccessSchema.ts';

import { CommandOutcomeSchema } from './CommandOutcomeSchema.ts';
import {
  aggregateContinuationPosition,
  commandSchedulePosition,
  EncodedAggregateCommandSchema,
} from './CommandSchema.ts';
import { EncodedOperationSchema } from './encodeOperation.ts';
import { CommandOperationSchema } from './evaluatedCommandOperation.ts';
import { PreparedExternalOperationSchema } from './externalOperation.ts';
import { AdmittedAggregateSubscriptionCommandSchema } from './subscriptionCommand.ts';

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
    commandSchedulePosition,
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
