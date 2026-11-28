import * as Context from 'effect/Context';

import type { IAggregateActorSessionAdmission } from '../ownerOperations/validateNativeActorSession.js';

/** Authenticated Actor state retained per instance. */
export class Initialized extends Context.Service<
  Initialized,
  {
    aggregateName: string;
    aggregateVersion: number;
    claims: IAggregateActorSessionAdmission['claims'];
    actorName: string;
    actorVersion: number;
  }
>()('AggregateAccessApi.Initialized') {}
