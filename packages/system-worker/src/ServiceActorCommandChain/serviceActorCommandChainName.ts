import { RoutePattern } from '@remix-run/route-pattern';
import * as Schema from 'effect/Schema';

import { actorCommandIdentity } from '../actorCommandHistory/actorCommandIdentity.js';
import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const serviceActorCommandChainName = {
  abbreviation: systemWorkerAbbreviations.serviceActorCommandChain,
  keyCodec: Schema.Struct({
    systemId: Schema.NonEmptyString,
    serviceName: Schema.NonEmptyString,
    actorName: Schema.NonEmptyString,
    identity: actorCommandIdentity,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:serviceName/:actorName/:identity',
  ),
};

export const serviceActorCommandChainNameUtils = makeRepoNameUtils(
  serviceActorCommandChainName,
);
export type IServiceActorCommandKey =
  typeof serviceActorCommandChainName.keyCodec.Type;
