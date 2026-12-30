import * as Schema from 'effect/Schema';

import { AggregateSessionLockSchema } from '../aggregateSession/AggregateSessionLockSchema.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';

export const ServiceSessionLockSchema = Schema.Struct({
  serviceName: Schema.NonEmptyString,
  serviceVersion: VersionSchema,
  identity: AggregateSessionLockSchema.fields.identity,
  identityBindings: AggregateSessionLockSchema.fields.identityBindings,
  sessionName: Schema.String,
  actorName: Schema.String,
  actorVersion: VersionSchema,
  contracts: AggregateSessionLockSchema.fields.contracts,
  models: AggregateSessionLockSchema.fields.models,
  aggregateModels: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});

export type IServiceSessionLock = Schema.Schema.Type<
  typeof ServiceSessionLockSchema
>;
