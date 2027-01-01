import { RoutePattern } from '@remix-run/route-pattern';
import * as Schema from 'effect/Schema';

import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { actorRepoIdentity } from '../projection/actorRepoIdentity.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const serviceActorChainName = {
  abbreviation: systemWorkerAbbreviations.serviceActorChain,
  keyCodec: Schema.Struct({
    systemId: Schema.NonEmptyString,
    serviceName: Schema.NonEmptyString,
    actorName: Schema.NonEmptyString,
    identity: actorRepoIdentity,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:serviceName/:actorName/:identity',
  ),
};

export const serviceActorChainNameUtils = makeRepoNameUtils(
  serviceActorChainName,
);
export type IServiceActorKey = typeof serviceActorChainName.keyCodec.Type;
