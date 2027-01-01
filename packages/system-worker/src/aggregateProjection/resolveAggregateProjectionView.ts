import type { IAnyAggregateRelease } from '@zerospin/core/aggregate/types';
import { resolveAggregateActorVersion } from '@zerospin/core/aggregateActor/getAggregateActorVersion';
import type { IDb } from '@zerospin/core/drizzle/types';
import { readSelectedResources } from '@zerospin/core/models/reads/readSelectedResources';
import { visibleModels } from '@zerospin/core/models/selectionModels';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { pick } from 'es-toolkit';

import type { IAggregateActorVersionKey } from '../AggregateActorVersionRepo/aggregateActorVersionRepoName.js';
import {
  bindProjection,
  validateActorIdentity,
} from '../projection/actorProjection.js';

/** Resolve the Actor selection under its exact owner release. */
export const resolveAggregateProjectionView = Effect.fn(
  'resolveAggregateProjectionView',
)(function* (props: {
  key: IAggregateActorVersionKey;
  aggregateRelease: IAnyAggregateRelease;
}) {
  const { key, aggregateRelease } = props;
  const actor = yield* resolveAggregateActorVersion(
    { [aggregateRelease.version]: aggregateRelease },
    key,
  );
  if (actor.ownerWide || (actor.membership && !actor.session)) {
    yield* validateActorIdentity({ actor, identity: key.identity });
    return (_db: IDb) => Effect.succeed([]);
  }
  if (!actor.session || !actor.exposedModels) {
    return yield* makeZerospinError('actor-capability-mismatch');
  }
  const { exposedModels } = actor;
  yield* validateActorIdentity({ actor, identity: key.identity });
  const projection = yield* bindProjection({ actor, identity: key.identity });
  return (db: IDb) =>
    readSelectedResources({
      db,
      models: { ...visibleModels(aggregateRelease), ...actor.ownedModels },
      exposedModels,
      selections: pick(actor.capturedSelections, Object.keys(exposedModels)),
      identity: { ...projection, aggregateId: key.aggregateId },
    });
});
