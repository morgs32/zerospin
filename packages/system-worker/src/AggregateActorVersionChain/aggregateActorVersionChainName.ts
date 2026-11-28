import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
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
    userId: Schema.fromJsonString(Schema.String),
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:aggregateId/:aggregateName/:aggregateVersion/:actorName/:actorVersion/:userId',
  ),
};

export const aggregateActorVersionChainNameUtils = makeRepoNameUtils(
  aggregateActorVersionChainName,
);
