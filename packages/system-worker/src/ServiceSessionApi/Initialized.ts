import type { IServiceSessionLock } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import type { ISystemId } from '@zerospin/core/system/types';
import * as Context from 'effect/Context';

import type { IServiceActorSessionAdmission } from '../ownerOperations/validateNativeActorSession.js';

/** Authorized identity retained privately by one session capability. */
export class Initialized extends Context.Service<
  Initialized,
  {
    readonly claims: IServiceActorSessionAdmission['claims'];
    readonly projection: IServiceActorSessionAdmission['projection'];

    readonly initializedThrough?: number;
    readonly sessionName: string;
    readonly serviceSessionLock: IServiceSessionLock;
    readonly serviceName: string;
    serviceVersion: number;
    readonly systemId: ISystemId;
  }
>()('ServiceSessionApi.Initialized') {}
