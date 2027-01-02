import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { actorRepoIdentity } from '../projection/actorRepoIdentity.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

const ownerKeyFields = {
  systemId: Schema.NonEmptyString,
  aggregateId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionFromStringSchema,
};

export const AggregateActorVersionKeySchema = Schema.Struct({
  ...ownerKeyFields,
  actorName: Schema.NonEmptyString,
  identity: actorRepoIdentity,
  actorVersion: VersionFromStringSchema,
});
export type IAggregateActorVersionKey =
  typeof AggregateActorVersionKeySchema.Type;

const ownerNamePattern =
  '/:systemId/:aggregateId/:aggregateName/:aggregateVersion';

/** Physical AggregateActorVersionRepo identity shared by lookup and inspection. */
export const aggregateActorVersionRepoName = {
  abbreviation: systemWorkerAbbreviations.aggregateActorVersionRepo,
  keyCodec: AggregateActorVersionKeySchema,
  namePattern: RoutePattern.parse(
    `${ownerNamePattern}/:actorName/:actorVersion/:identity`,
  ),
};

export const aggregateActorVersionRepoNameUtils = makeRepoNameUtils(
  aggregateActorVersionRepoName,
);

const actorOwnerName = makeRepoNameUtils({
  abbreviation: aggregateActorVersionRepoName.abbreviation,
  keyCodec: Schema.Struct(ownerKeyFields),
  namePattern: RoutePattern.parse(ownerNamePattern),
});

/** Bound the indexed physical Actor inventory to one exact owner release. */
export const aggregateActorOwnerNameRange = (
  key: Parameters<typeof actorOwnerName.makeName>[0],
) =>
  actorOwnerName.makeName(key).pipe(
    // In SQLite name order, '0' immediately follows the physical separator '/'.
    Effect.map(name => ({ after: `${name}/`, before: `${name}0` })),
  );
