import type { IDb } from '@zerospin/core/drizzle/types';
import { readSelectedResources } from '@zerospin/core/models/reads/readSelectedResources';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import * as Effect from 'effect/Effect';

export const readServiceResources = Effect.fn('readServiceResources')(
  function* (
    db: IDb,
    serviceRelease: IAnyServiceRelease,
    actor: IAnyServiceActorRelease,
    userId: string,
  ) {
    return yield* readSelectedResources({
      db,
      models: serviceRelease.models,
      exposedModels: actor.exposedModels,
      requireReferenceClosure: true,
      selections: actor.capturedSelections,
      identity: { userId },
    });
  },
);
