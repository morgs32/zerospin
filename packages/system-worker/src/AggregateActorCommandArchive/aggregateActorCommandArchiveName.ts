import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { aggregateActorChainName } from '../AggregateActorChain/aggregateActorChainName.js';
import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const aggregateActorCommandArchiveName = {
  abbreviation: systemWorkerAbbreviations.aggregateActorCommandArchive,
  keyCodec: Schema.Struct({
    ...aggregateActorChainName.keyCodec.fields,
    firstActorCommandIndex: VersionFromStringSchema,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:aggregateId/:aggregateName/:actorName/:identity/:firstActorCommandIndex',
  ),
};

export const aggregateActorCommandArchiveNameUtils = makeRepoNameUtils(
  aggregateActorCommandArchiveName,
);
