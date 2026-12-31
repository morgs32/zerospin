import type { IAggregateSessionLock } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import type { IAggregateId } from '@zerospin/core/models/types';
import type { ISystemId } from '@zerospin/core/system/types';
import * as Context from 'effect/Context';

import type { IAggregateActorSessionAdmission } from '../ownerOperations/validateNativeActorSession.js';

/** Authorized identity retained privately by one session capability. */
export class Initialized extends Context.Service<
  Initialized,
  {
    readonly aggregateId: IAggregateId;
    readonly aggregateName: string;
    aggregateVersion: number;
    readonly claims: IAggregateActorSessionAdmission['claims'];
    actorName: string;
    actorVersion: number;

    readonly initializedThrough?: number;
    readonly sessionName: string;
    readonly aggregateSessionLock: IAggregateSessionLock;
    readonly systemId: ISystemId;
  }
>()('AggregateSessionApi.Initialized') {}
