import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

// Both directions bind the same verified Aggregate instance. The receiving
// domain method determines which release publishes the Actor.
export const SelectionBindingSchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
  aggregateId: Schema.NonEmptyString,
  serviceName: Schema.NonEmptyString,
  serviceVersion: VersionSchema,
  actorName: Schema.NonEmptyString,
  actorVersion: VersionSchema,
  namespace: Schema.NonEmptyString,
});
export type ISelectionBinding = typeof SelectionBindingSchema.Type;
