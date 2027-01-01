import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import * as Tuple from 'effect/Tuple';

import { ActorAccessSchema } from '../actor/ActorAccessSchema.ts';

import { CommandOutcomeSchema } from './CommandOutcomeSchema.ts';
import {
  commandSchedulePosition,
  EncodedServiceCommandSchema,
  serviceContinuationPosition,
} from './CommandSchema.ts';
import { EncodedOperationSchema } from './encodeOperation.ts';
import { CommandOperationSchema } from './evaluatedCommandOperation.ts';
import { PreparedExternalOperationSchema } from './externalOperation.ts';
import { AdmittedServiceSubscriptionCommandSchema } from './subscriptionCommand.ts';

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

export type IEvaluatedServiceCommand =
  typeof EvaluatedServiceCommandSchema.Type;
