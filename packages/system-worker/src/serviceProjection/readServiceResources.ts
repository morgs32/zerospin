import type { IDb } from '@zerospin/core/drizzle/types';
import { readSelectedResources } from '@zerospin/core/models/reads/readSelectedResources';
import { visibleModels } from '@zerospin/core/models/selectionModels';
import type { IAnyServiceRelease } from '@zerospin/core/service/types';
import type { IAnyServiceActorRelease } from '@zerospin/core/serviceActor/types';
import * as Effect from 'effect/Effect';
import { pick } from 'es-toolkit';

import {
  bindProjection,
  validateActorIdentity,
} from '../projection/actorProjection.js';

export const readServiceResources = Effect.fn('readServiceResources')(
  function* (
    db: IDb,
    serviceRelease: IAnyServiceRelease,
    actor: IAnyServiceActorRelease,
    identity: Readonly<Record<string, unknown>>,
  ) {
    yield* validateActorIdentity({ actor, identity });
    if (!actor.exposedModels) return [];
    const { exposedModels } = actor;
    return yield* readSelectedResources({
      db,
      models: { ...visibleModels(serviceRelease), ...actor.ownedModels },
      exposedModels,
      selections: pick(actor.capturedSelections, Object.keys(exposedModels)),
      identity: yield* bindProjection({ actor, identity }),
    });
  },
);
