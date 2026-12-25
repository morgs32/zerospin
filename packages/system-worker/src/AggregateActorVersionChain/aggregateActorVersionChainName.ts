import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { ProjectionKey } from '../projection/actorProjection.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

/** Physical AggregateActorVersionChain identity shared by lookup and inspection. */
export const aggregateActorVersionChainName = {
  abbreviation: systemWorkerAbbreviations.aggregateActorVersionChain,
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

export const aggregateActorVersionChainNameUtils = makeRepoNameUtils(
  aggregateActorVersionChainName,
);
