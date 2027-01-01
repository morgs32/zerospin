import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';
import { IdentityBindingsSchema } from '../identity/IdentityBindingsSchema.ts';

export const AggregateSessionLockSchema = Schema.Struct({
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
  identity: Schema.Record(Schema.NonEmptyString, Schema.Json),
  identityBindings: IdentityBindingsSchema,
  sessionName: Schema.String,
  origin: Schema.Struct({
    kind: Schema.Literal('actor'),
    actorName: Schema.String,
    actorVersion: VersionSchema,
  }),
  serviceModels: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  models: Schema.Record(
    Schema.String,
    Schema.Struct({
      modelName: Schema.String,
      version: VersionSchema,
      projectedShape: Schema.optionalKey(Schema.JsonObject),
    }),
  ),
  contracts: Schema.Record(
    Schema.String,
    Schema.Struct({
      commandName: Schema.String,
      protectedKeys: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
      version: VersionSchema,
    }),
  ),
});

export type IAggregateSessionLock = Schema.Schema.Type<
  typeof AggregateSessionLockSchema
>;
