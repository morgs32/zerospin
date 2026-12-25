import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { resolveAggregateActorVersion } from '@zerospin/core/aggregateActor/getAggregateActorVersion';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { readSelectedResources } from '@zerospin/core/models/reads/readSelectedResources';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { pick } from 'es-toolkit';

import { projectionField } from './aggregateProjectionIdentity.js';

const aggregateKey = {
  systemId: Schema.NonEmptyString,
  aggregateId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
};
export const AggregateProjectionKeySchema = Schema.Struct({
  ...aggregateKey,
  actorName: Schema.NonEmptyString,
  actorVersion: VersionSchema,
  userId: Schema.String,
});
export type IAggregateProjectionKey = Schema.Schema.Type<
  typeof AggregateProjectionKeySchema
>;

/** Resolve the Actor selection under its exact owner release. */
export const resolveAggregateProjectionView = Effect.fn(
  'resolveAggregateProjectionView',
)(function* (props: {
  key: IAggregateProjectionKey;
  aggregateRelease: IAnyAggregateRelease;
}) {
  const { key, aggregateRelease } = props;
  const actor = yield* resolveAggregateActorVersion(
    { [aggregateRelease.version]: aggregateRelease },
    key,
  );
  if (!actor.session) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }
  const { exposedModels } = actor.session;
  const field = actor.authentication?.identity
    ? yield* projectionField(actor)
    : 'userId';
  const projection: Record<string, string> = { aggregateId: key.aggregateId };
  if (field !== undefined) projection[field] = key.userId;
  return (db: IDb) =>
    readSelectedResources({
      db,
      models: aggregateRelease.models,
      exposedModels,
      selections: pick(actor.capturedSelections, Object.keys(exposedModels)),
      identity: projection,
    });
});
