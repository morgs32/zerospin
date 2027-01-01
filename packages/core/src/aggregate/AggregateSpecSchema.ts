import * as Schema from 'effect/Schema';

import { ContractExtensionsSpecSchema } from '../contracts/ContractSpecSchema.ts';
import { AuthoredNameSchema } from '../declaration/AuthoredNameSchema.ts';
import {
  checkSubscriptionKeys,
  SubscriptionContractsSpecSchema,
} from '../declaration/checkSubscriptionGrants.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import { AggregateApiGrantSchema } from '../system/aggregateApiGrants.ts';

/** Exact owner release bindings resolve through the enclosing SystemSpec registries. */
export const AggregateSpecSchema = Schema.Struct({
  aggregateApiGrants: Schema.optionalKey(Schema.Array(AggregateApiGrantSchema)),
  name: AuthoredNameSchema,
  version: VersionSchema,
  branchFrom: Schema.optionalKey(VersionSchema),
  rebuildFrom: Schema.optionalKey(VersionSchema),
  subscriptions: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({
        serviceName: AuthoredNameSchema,
        serviceVersion: VersionSchema,
        actorName: Schema.NonEmptyString,
        actorVersion: VersionSchema,
        contracts: SubscriptionContractsSpecSchema,
      }),
    ).check(Schema.makeFilter(checkSubscriptionKeys)),
  ),
  apiMethods: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  models: Schema.Record(Schema.String, VersionSchema),
  contracts: Schema.Record(Schema.String, VersionSchema),
  scheduledContracts: Schema.optionalKey(
    Schema.Record(Schema.String, VersionSchema),
  ),
  trustedContracts: Schema.Record(Schema.String, VersionSchema),
  deprecatedContracts: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  endSupport: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
  external: Schema.Record(Schema.String, VersionSchema),
  actors: Schema.Record(Schema.String, VersionSchema),
  extensions: Schema.optionalKey(ContractExtensionsSpecSchema),
}).check(
  Schema.makeFilter(
    release =>
      release.branchFrom === undefined ||
      release.rebuildFrom === undefined ||
      'An Aggregate release can only name one predecessor',
  ),
);
export type IAggregateSpec = typeof AggregateSpecSchema.Type;
