import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { actorRepoIdentity } from '../projection/actorRepoIdentity.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

const ownerKeyFields = {
  systemId: Schema.NonEmptyString,
  serviceName: Schema.NonEmptyString,
  serviceVersion: VersionFromStringSchema,
};

export const ServiceActorVersionKeySchema = Schema.Struct({
  ...ownerKeyFields,
  actorName: Schema.NonEmptyString,
  identity: actorRepoIdentity,
  actorVersion: VersionFromStringSchema,
});
export type IServiceActorVersionKey = typeof ServiceActorVersionKeySchema.Type;

const ownerNamePattern = '/:systemId/:serviceName/:serviceVersion';

/** Physical identity of one service release's actor projection resource owner. */
export const serviceActorVersionRepoName = {
  abbreviation: systemWorkerAbbreviations.serviceActorVersionRepo,
  keyCodec: ServiceActorVersionKeySchema,
  namePattern: RoutePattern.parse(
    `${ownerNamePattern}/:actorName/:actorVersion/:identity`,
  ),
};

export const serviceActorVersionRepoNameUtils = makeRepoNameUtils(
  serviceActorVersionRepoName,
);

const actorOwnerName = makeRepoNameUtils({
  abbreviation: serviceActorVersionRepoName.abbreviation,
  keyCodec: Schema.Struct(ownerKeyFields),
  namePattern: RoutePattern.parse(ownerNamePattern),
});

/** Bound the indexed physical Actor inventory to one exact owner release. */
export const serviceActorOwnerNameRange = (
  key: Parameters<typeof actorOwnerName.makeName>[0],
) =>
  actorOwnerName.makeName(key).pipe(
    // In SQLite name order, '0' immediately follows the physical separator '/'.
    Effect.map(name => ({ after: `${name}/`, before: `${name}0` })),
  );
