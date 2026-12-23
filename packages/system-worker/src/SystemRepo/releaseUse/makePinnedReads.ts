import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson, IZerospinOutcome } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

import type {
  IPinnedReadCount,
  IPinnedReadRepoType,
  IReleaseUseRegistration,
} from './releaseUse.js';

type IPinnedReadRegistration = Pick<
  IReleaseUseRegistration,
  'release' | 'repoName' | 'durableObjectId'
> & { repoType: IPinnedReadRepoType };

type IPinnedReadsCatalog = Pick<
  ReturnType<Cloudflare.IDORepoNamespaces['SYSTEM_REPO']['getByName']>,
  'registerReleaseUse' | 'releaseReleaseUse'
>;

interface IActiveReads {
  registration: IReleaseUseRegistration;
  grant: Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  counts: Map<string, number>;
}

/** Each executing Repo activation shares one catalog registration across overlapping reads. */
export function makePinnedReads(owner: IPinnedReadRegistration) {
  let active: IActiveReads | undefined;

  async function withCatalog(
    call: (
      catalog: IPinnedReadsCatalog,
    ) => Promise<IRpcEnvelope<void, IZerospinErrorJson>>,
  ) {
    const installation = env.ZEROSPIN_HOSTED_REGISTRATION;
    if (installation) {
      const versionId = env.ZEROSPIN_VERSION_METADATA?.id ?? '';
      return call({
        registerReleaseUse: registration =>
          installation.registerReleaseUse(registration, versionId),
        releaseReleaseUse: registration =>
          installation.releaseReleaseUse(registration, versionId),
      });
    }
    const issuer = env.ZEROSPIN_HOSTED_RELEASE_RPC;
    if (issuer !== undefined && owner.repoType === 'ServiceVersionRepo') {
      using rpc = await issuer.getReleaseRpc();
      return await call(rpc);
    }
    return call(env.SYSTEM_REPO.getByName('system'));
  }

  function run<A, E>(
    method: string,
    read: () => Promise<IRpcEnvelope<A, E>>,
  ): Promise<IRpcEnvelope<A, E | IZerospinErrorJson>>;
  function run<A, E>(
    method: string,
    read: () => IZerospinOutcome<A, E> | Promise<IZerospinOutcome<A, E>>,
  ): Promise<IZerospinOutcome<A, E | IZerospinErrorJson>>;
  async function run<A>(method: string, read: () => A | Promise<A>) {
    if (!active) {
      const registration = { ...owner, registrationId: crypto.randomUUID() };
      active = {
        registration,
        counts: new Map(),
        grant: withCatalog(catalog => catalog.registerReleaseUse(registration)),
      };
    }
    const use = active;
    use.counts.set(method, (use.counts.get(method) ?? 0) + 1);
    let refused = false;
    try {
      const grant = await use.grant;
      const { result, telemetry } = grant;
      if (result._tag === 'Failure') {
        refused = true;
        return { result, telemetry };
      }
      await Effect.runPromise(readRpcEnvelope(grant));
      return await read();
    } finally {
      const remaining = (use.counts.get(method) ?? 1) - 1;
      if (remaining) use.counts.set(method, remaining);
      else use.counts.delete(method);
      if (use.counts.size === 0) {
        active = undefined;
        if (!refused) {
          const reply = await withCatalog(catalog =>
            catalog.releaseReleaseUse(use.registration),
          );
          await Effect.runPromise(readRpcEnvelope(reply));
        }
      }
    }
  }

  return {
    run,
    inspect(registrationId: string) {
      const reads: IPinnedReadCount[] =
        active?.registration.registrationId === registrationId
          ? Array.from(active.counts, ([method, count]) => ({ method, count }))
          : [];
      return { durableObjectId: owner.durableObjectId, reads };
    },
  };
}
