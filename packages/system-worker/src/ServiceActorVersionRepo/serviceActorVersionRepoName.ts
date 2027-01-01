import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { actorRepoIdentity } from '../projection/actorRepoIdentity.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const ServiceActorVersionKeySchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  serviceName: Schema.NonEmptyString,
  actorName: Schema.NonEmptyString,
  identity: actorRepoIdentity,
  serviceVersion: VersionFromStringSchema,
  actorVersion: VersionFromStringSchema,
});
export type IServiceActorVersionKey = typeof ServiceActorVersionKeySchema.Type;

/** Physical identity of one service release's actor projection resource owner. */
export const serviceActorVersionRepoName = {
  abbreviation: systemWorkerAbbreviations.serviceActorVersionRepo,
  keyCodec: ServiceActorVersionKeySchema,
  namePattern: RoutePattern.parse(
    '/:systemId/:serviceName/:serviceVersion/:actorName/:actorVersion/:identity',
  ),
};

export const serviceActorVersionRepoNameUtils = makeRepoNameUtils(
  serviceActorVersionRepoName,
);
