import { omit } from 'es-toolkit';

import type { IAnyQueryDbVersion } from '../models/make/makeQueryDbVersion.ts';
import type { IAnyModels } from '../models/types.ts';

/** Owner policies use the Actor's declared read scope without its private tables. */
export function actorOwnerModels(actor: {
  db: IAnyQueryDbVersion;
  ownedModels?: IAnyModels;
}): IAnyModels {
  return actor.ownedModels
    ? omit(actor.db.models, Object.keys(actor.ownedModels))
    : actor.db.models;
}
