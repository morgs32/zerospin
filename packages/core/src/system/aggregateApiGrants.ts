import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

import { OwnerReleaseSchema } from './ownerReleaseDeployment.ts';
import type { ISystem } from './types.ts';

/** A deployment grants particular read methods to one calling release. */
export const AggregateApiGrantSchema = Schema.Struct({
  from: OwnerReleaseSchema,
  to: Schema.Struct({
    aggregateName: Schema.NonEmptyString,
    aggregateVersion: VersionSchema,
    methods: Schema.NonEmptyArray(Schema.NonEmptyString),
  }),
});
export type IAggregateApiGrant = typeof AggregateApiGrantSchema.Type;

export function validateAggregateApiGrants(
  system: ISystem,
  grants: readonly IAggregateApiGrant[],
) {
  for (const { from, to } of grants) {
    const caller =
      'aggregateName' in from
        ? system.aggregates[from.aggregateName]?.releases[from.aggregateVersion]
        : system.services[from.serviceName]?.releases[from.serviceVersion];
    const release =
      system.aggregates[to.aggregateName]?.releases[to.aggregateVersion];
    if (!caller || !release) {
      throw new Error('Aggregate API grant references an undeclared release');
    }
    for (const method of to.methods) {
      if (!Object.hasOwn(release.api, method)) {
        throw new Error(
          `Undeclared Aggregate API method in grant: ${to.aggregateName}@${to.aggregateVersion}.${method}`,
        );
      }
    }
  }
}
