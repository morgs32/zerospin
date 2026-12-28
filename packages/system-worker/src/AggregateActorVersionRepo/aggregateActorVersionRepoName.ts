import { RoutePattern } from '@remix-run/route-pattern';

import { AggregateActorVersionKeySchema } from '../AggregateActorExposedArchive/aggregateActorArchive.js';
import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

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
