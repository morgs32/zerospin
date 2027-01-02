import { ExternalOperationPositionSchema } from '@zerospin/core/contracts/CommandSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import {
  AggregateApiAddress,
  ServiceApiAddress,
} from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import * as Schema from 'effect/Schema';

const ExternalInvocationSource = Schema.Union([
  AggregateApiAddress,
  ServiceApiAddress,
]);

/** Private method descriptor used to retain a Service API pin for claimed work. */
export const ExternalInvocationRead = Schema.Struct({
  ...ExternalOperationPositionSchema.fields,
  externalContractName: Schema.NonEmptyString,
  externalContractVersion: VersionSchema,
  source: ExternalInvocationSource,
  alias: Schema.NonEmptyString,
  method: Schema.NonEmptyString,
});

export type IExternalInvocationRead = typeof ExternalInvocationRead.Type;
