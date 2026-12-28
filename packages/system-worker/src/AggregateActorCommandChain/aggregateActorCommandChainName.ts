import { RoutePattern } from '@remix-run/route-pattern';
import * as Schema from 'effect/Schema';

import { actorCommandIdentity } from '../actorCommandHistory/actorCommandIdentity.js';
import { makeRepoNameUtils } from '../makeDORepo/makeRepoNameUtils.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

export const aggregateActorCommandChainName = {
  abbreviation: systemWorkerAbbreviations.aggregateActorCommandChain,
  keyCodec: Schema.Struct({
    systemId: Schema.NonEmptyString,
    aggregateId: Schema.NonEmptyString,
    aggregateName: Schema.NonEmptyString,
    actorName: Schema.NonEmptyString,
    identity: actorCommandIdentity,
  }),
  namePattern: RoutePattern.parse(
    '/:systemId/:aggregateId/:aggregateName/:actorName/:identity',
  ),
};

export const aggregateActorCommandChainNameUtils = makeRepoNameUtils(
  aggregateActorCommandChainName,
);
export type IAggregateActorCommandKey =
  typeof aggregateActorCommandChainName.keyCodec.Type;
