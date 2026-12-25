import * as Context from 'effect/Context';

import type { IServiceActorSessionAdmission } from '../ownerOperations/validateNativeActorSession.js';

/** Capability admission state retained per instance. */
export class Initialized extends Context.Service<
  Initialized,
  {
    serviceName: string;
    serviceVersion: number;
    actorName: string;
    actorVersion: number;
    claims: IServiceActorSessionAdmission['claims'];
    readonly projection: IServiceActorSessionAdmission['projection'];
  }
>()('ServiceAccessApi.Initialized') {}
