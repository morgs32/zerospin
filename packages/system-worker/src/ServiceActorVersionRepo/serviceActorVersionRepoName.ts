import { RoutePattern } from '@remix-run/route-pattern';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { ServiceActorVersionKeySchema } from '../ServiceActorExposedArchive/serviceActorArchive.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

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
