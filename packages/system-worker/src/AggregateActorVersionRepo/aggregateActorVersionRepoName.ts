import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { ProjectionKey } from '../projection/actorProjection.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

/** Physical AggregateActorVersionRepo identity shared by lookup and inspection. */
export const aggregateActorVersionRepoName = {
  abbreviation: systemWorkerAbbreviations.aggregateActorVersionRepo,
  keyCodec: Schema.Struct({
    systemId: Schema.String,
    aggregateId: Schema.String,
    aggregateName: Schema.String,
    aggregateVersion: VersionFromStringSchema,
    actorName: Schema.String,
    actorVersion: VersionFromStringSchema,
    projection: ProjectionKey,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:aggregateId/:aggregateName/:aggregateVersion/:actorName/:actorVersion/:projection',
  ),
};

export const aggregateActorVersionRepoNameUtils = makeRepoNameUtils(
  aggregateActorVersionRepoName,
);
