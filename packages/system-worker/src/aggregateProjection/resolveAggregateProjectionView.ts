import { getAggregateAgentRelease } from '@zerospin/core/agent/getAgentRelease';
import { readAgentResources } from '@zerospin/core/agent/readAgentResources';
import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { resolveAggregateActorVersion } from '@zerospin/core/aggregateActor/getAggregateActorVersion';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import type { IDb } from '@zerospin/core/drizzle/types';
import { readSelectedResources } from '@zerospin/core/models/reads/readSelectedResources';
import { System } from '@zerospin/core/system/System';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

const aggregateKey = {
  systemId: Schema.NonEmptyString,
  aggregateId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
};
export const AggregateProjectionKeySchema = Schema.Union([
  Schema.Struct({
    ...aggregateKey,
    actorName: Schema.NonEmptyString,
    actorVersion: VersionSchema,
    userId: Schema.String,
  }),
  Schema.Struct({
    ...aggregateKey,
    agentName: Schema.NonEmptyString,
    agentVersion: VersionSchema,
  }),
]);
export type IAggregateProjectionKey = Schema.Schema.Type<
  typeof AggregateProjectionKeySchema
>;

/** Resolve the Actor selection or scheduled Agent projection under its exact owner release. */
export const resolveAggregateProjectionView = Effect.fn(
  'resolveAggregateProjectionView',
)(function* (props: {
  key: IAggregateProjectionKey;
  aggregateRelease: IAnyAggregateRelease;
}) {
  const { key, aggregateRelease } = props;
  const system = yield* System;
  if ('agentName' in key) {
    const agent = getAggregateAgentRelease(system, key);
    return (db: IDb) => readAgentResources({ db, agent });
  }
  const actor = yield* resolveAggregateActorVersion(
    { [aggregateRelease.version]: aggregateRelease },
    key,
  );
  return (db: IDb) =>
    readSelectedResources({
      db,
      models: aggregateRelease.models,
      exposedModels: actor.exposedModels,
      selections: actor.capturedSelections,
      identity: { userId: key.userId, aggregateId: key.aggregateId },
    });
});
