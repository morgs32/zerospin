import {
  ExternalOperationPositionSchema,
  RecordedAggregateInputSchema,
  RecordedServiceInputSchema,
  type IExternalOperationPosition,
} from '@zerospin/core/contracts/CommandSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';

const PositiveIndex = Schema.Int.check(Schema.isGreaterThan(0));
export const InvocationStatus = Schema.Literals([
  'queued',
  'running',
  'observed',
  'submitting',
  'conflict',
]);
const assignment = {
  enqueueIndex: PositiveIndex,
  ...ExternalOperationPositionSchema.fields,
  externalContractName: Schema.NonEmptyString,
  externalContractVersion: VersionSchema,
  payload: Schema.Json,
};
export const ServiceInvocation = Schema.Struct({
  ...assignment,
  parentServiceIndex: PositiveIndex,
});
export const AggregateInvocation = Schema.Struct({
  ...assignment,
  parentAggregateIndex: PositiveIndex,
});
export const ServiceExternalContinuationSchema = Schema.Struct({
  parentServiceIndex: PositiveIndex,
  ...ExternalOperationPositionSchema.fields,
  command: Schema.Struct({
    ...RecordedServiceInputSchema.fields,
    origin: Schema.Literal('continuation'),
  }),
});
export const AggregateExternalContinuationSchema = Schema.Struct({
  parentAggregateIndex: PositiveIndex,
  ...ExternalOperationPositionSchema.fields,
  command: Schema.Struct({
    ...RecordedAggregateInputSchema.fields,
    origin: Schema.Literal('continuation'),
  }),
});
export function makeServiceContinuationAcknowledgementSchema({
  parentServiceIndex,
}: typeof ServiceExternalContinuationSchema.Type) {
  return Schema.Struct({
    serviceIndex: Schema.Int.check(Schema.isGreaterThan(parentServiceIndex)),
  });
}
export function makeAggregateContinuationAcknowledgementSchema({
  parentAggregateIndex,
}: typeof AggregateExternalContinuationSchema.Type) {
  return Schema.Struct({
    aggregateIndex: Schema.Int.check(
      Schema.isGreaterThan(parentAggregateIndex),
    ),
  });
}
export type IEnqueueAcknowledgement = { acknowledgedEnqueueIndex: number };

export interface IInvocationInspection<SUBMISSION> {
  acknowledgedEnqueueIndex: number;
  invocation:
    | (IExternalOperationPosition & {
        enqueueIndex: number;
        status: typeof InvocationStatus.Type;
        externalContractName?: string;
        externalContractVersion?: typeof VersionSchema.Type;
        submission: SUBMISSION | null;
        conflict: typeof PublicFailureSchema.Type | null;
      })
    | null;
}
