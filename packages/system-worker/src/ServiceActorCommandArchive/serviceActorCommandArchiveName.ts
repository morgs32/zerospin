import { RoutePattern } from '@remix-run/route-pattern';
import { VersionFromStringSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { serviceActorCommandChainName } from '../ServiceActorCommandChain/serviceActorCommandChainName.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const serviceActorCommandArchiveName = {
  abbreviation: systemWorkerAbbreviations.serviceActorCommandArchive,
  keyCodec: Schema.Struct({
    ...serviceActorCommandChainName.keyCodec.fields,
    firstActorCommandIndex: VersionFromStringSchema,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:serviceName/:actorName/:identity/:firstActorCommandIndex',
  ),
};

export const serviceActorCommandArchiveNameUtils = makeRepoNameUtils(
  serviceActorCommandArchiveName,
);
