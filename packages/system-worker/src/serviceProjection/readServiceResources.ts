import type { IDb } from '@zerospin/core/drizzle/types';
import { readSelectedResources } from '@zerospin/core/models/reads/readSelectedResources';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { pick } from 'es-toolkit';

export const readServiceResources = Effect.fn('readServiceResources')(
  function* (
    db: IDb,
    serviceRelease: IAnyServiceRelease,
    actor: IAnyServiceActorRelease,
    projection: Readonly<Record<string, string>>,
  ) {
    if (!actor.session) {
      return yield* makeZerospinError('actor-capability-mismatch');
    }
    const { exposedModels } = actor.session;
    return yield* readSelectedResources({
      db,
      models: serviceRelease.models,
      exposedModels,
      selections: pick(actor.capturedSelections, Object.keys(exposedModels)),
      identity: projection,
    });
  },
);
