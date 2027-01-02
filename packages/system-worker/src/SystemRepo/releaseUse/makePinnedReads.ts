import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import {
  makeZerospinError,
  type IResult,
  type IZerospinErrorJson,
} from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import type { IExternalInvocationRead } from '../../externalOperations/externalInvocationRead.js';

import type {
  IPinnedReadCount,
  IPinnedReadRepoType,
  IPinnedReadRequest,
  IReleaseUseRegistration,
} from './releaseUse.js';

type IPinnedReadRegistration = Pick<
  IReleaseUseRegistration,
  'release' | 'repoName' | 'durableObjectId'
> & { repoType: IPinnedReadRepoType };

interface IActiveReads {
  registration: IReleaseUseRegistration;
  registered: boolean;
  counts: Map<string, number>;
}

/** Each executing Repo activation shares one catalog registration across overlapping reads. */
export function makePinnedReads(owner: IPinnedReadRegistration) {
  let active: IActiveReads | undefined;

  async function updateReleaseUse(
    method: 'registerReleaseUse' | 'releaseReleaseUse',
    registration: IPinnedReadRequest,
  ) {
    const installation = env.ZEROSPIN_HOSTED_REGISTRATION;
    if (installation) {
      return installation[method](
        registration,
        env.ZEROSPIN_VERSION_METADATA?.id ?? '',
      );
    }
    return env.SYSTEM_REPO.getByName('system')[method](registration);
  }

  function run<A, E>(
    method: string,
    read: () => Promise<IRpcEnvelope<A, E>>,
  ): Promise<IRpcEnvelope<A, E | IZerospinErrorJson>> {
    return withPin<IRpcEnvelope<A, E | IZerospinErrorJson>>(
      method,
      read,
      (result, telemetry) => ({ result, telemetry }),
    );
  }

  function runNamed<A, E>(
    method: string,
    read: () => Promise<IResult<A, E>>,
    externalInvocation?: IExternalInvocationRead,
  ): Promise<IResult<A, E>> {
    return withPin(
      method,
      read,
      ({ failure }) => {
        throw makeZerospinError(failure);
      },
      externalInvocation,
    );
  }

  async function withPin<A>(
    method: string,
    read: () => Promise<A>,
    onRefusal: (
      result: Extract<IResult<never, IZerospinErrorJson>, { _tag: 'Failure' }>,
      telemetry: IRpcEnvelope<void, IZerospinErrorJson>['telemetry'],
    ) => A,
    externalInvocation?: IExternalInvocationRead,
  ): Promise<A> {
    if (!active) {
      const registration = { ...owner, registrationId: crypto.randomUUID() };
      active = {
        registration,
        counts: new Map(),
        registered: false,
      };
    }
    const use = active;
    use.counts.set(method, (use.counts.get(method) ?? 0) + 1);
    try {
      // Overlapping reads share their inspection record, but each read needs
      // its own admission decision after the catalog fence.
      const grant = await updateReleaseUse(
        'registerReleaseUse',
        externalInvocation === undefined
          ? use.registration
          : { ...use.registration, externalInvocation },
      );
      const { result, telemetry } = grant;
      if (result._tag === 'Failure') {
        return onRefusal(result, telemetry);
      }
      use.registered = true;
      await Effect.runPromise(readRpcEnvelope(grant));
      return await read();
    } finally {
      const remaining = (use.counts.get(method) ?? 1) - 1;
      if (remaining) use.counts.set(method, remaining);
      else use.counts.delete(method);
      if (use.counts.size === 0) {
        active = undefined;
        if (use.registered) {
          const reply = await updateReleaseUse(
            'releaseReleaseUse',
            use.registration,
          );
          await Effect.runPromise(readRpcEnvelope(reply));
        }
      }
    }
  }

  return {
    run,
    runNamed,
    inspect(registrationId: string) {
      const reads: IPinnedReadCount[] =
        active?.registration.registrationId === registrationId
          ? Array.from(active.counts, ([method, count]) => ({ method, count }))
          : [];
      return { durableObjectId: owner.durableObjectId, reads };
    },
  };
}
