import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { actorCommandIdentity } from '../actorCommandHistory/actorCommandIdentity.js';

export const ImportedResourceCheckpointSchema = Schema.Struct({
  caughtUpThrough: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
  ),
  dispositionChainHash: Schema.String.check(
    Schema.isPattern(/^[a-f0-9]{64}$/u),
  ),
});

export const ActorSubscriptionIdentity = Schema.Struct({
  actorName: Schema.NonEmptyString,
  actorVersion: VersionSchema,
  identity: Schema.toType(actorCommandIdentity),
});

/** Exact actor in this release and the checkpoint committed by its resource Repo. */
export const ImportedActorEnrollment = Schema.Struct({
  ...ActorSubscriptionIdentity.fields,
  checkpoint: ImportedResourceCheckpointSchema,
});
