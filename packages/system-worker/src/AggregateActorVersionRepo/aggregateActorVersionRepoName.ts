import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { actorRepoIdentity } from '../projection/actorRepoIdentity.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const AggregateActorVersionKeySchema = Schema.Struct({
  systemId: Schema.NonEmptyString,
  aggregateId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  actorName: Schema.NonEmptyString,
  identity: actorRepoIdentity,
  aggregateVersion: VersionFromStringSchema,
  actorVersion: VersionFromStringSchema,
});
export type IAggregateActorVersionKey =
  typeof AggregateActorVersionKeySchema.Type;

/** Physical AggregateActorVersionRepo identity shared by lookup and inspection. */
export const aggregateActorVersionRepoName = {
  abbreviation: systemWorkerAbbreviations.aggregateActorVersionRepo,
  keyCodec: AggregateActorVersionKeySchema,
  namePattern: RoutePattern.parse(
    '/:systemId/:aggregateId/:aggregateName/:aggregateVersion/:actorName/:actorVersion/:identity',
  ),
};

export const aggregateActorVersionRepoNameUtils = makeRepoNameUtils(
  aggregateActorVersionRepoName,
);
