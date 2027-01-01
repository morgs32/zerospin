import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

// Both directions bind the same verified Aggregate instance. The receiving
// domain method determines the source of the Actor selection.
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

/** Scope in-memory grouping to the verified selection and destination Chain. */
export function selectionStreamKey(
  binding: ISelectionBinding,
  publisherVersion: number,
) {
  return JSON.stringify([
    binding.systemId,
    binding.aggregateName,
    binding.aggregateId,
    binding.serviceName,
    publisherVersion,
    binding.actorName,
    binding.actorVersion,
    binding.namespace,
  ]);
}
