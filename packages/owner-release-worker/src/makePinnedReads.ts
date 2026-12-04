import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type {
  IPinnedReadCount,
  IReleaseUseRegistration,
} from '@zerospin/system-worker/SystemRepo/releaseUse/releaseUse';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';

type IPinnedReadRegistration = Pick<
  IReleaseUseRegistration,
  'release' | 'repoType' | 'repoName' | 'durableObjectId'
>;

type IPinnedReadsCatalog = Pick<
  ReturnType<Cloudflare.IDORepoNamespaces['SYSTEM_REPO']['getByName']>,
  'registerReleaseUse' | 'releaseReleaseUse'
>;

interface IActiveReads {
  registration: IReleaseUseRegistration;
  grant: Promise<void>;
  counts: Map<string, number>;
}

/** Each executing Repo activation shares one catalog registration across overlapping reads. */
export function makePinnedReads(owner: IPinnedReadRegistration) {
  let active: IActiveReads | undefined;

  async function withCatalog(
    call: (
      catalog: IPinnedReadsCatalog,
    ) => ReturnType<IPinnedReadsCatalog['registerReleaseUse']>,
  ) {
    const issuer = env.ZEROSPIN_HOSTED_RELEASE_RPC;
    let reply;
    if (issuer !== undefined) {
      using rpc = await issuer.getReleaseRpc();
      reply = await call(rpc);
    } else {
      reply = await call(env.SYSTEM_REPO.getByName('system'));
    }
    return Effect.runPromise(readRpcEnvelope(reply));
  }

  return {
    inspect(registrationId: string) {
      const reads: IPinnedReadCount[] =
        active?.registration.registrationId === registrationId
          ? Array.from(active.counts, ([method, count]) => ({ method, count }))
          : [];
      return { durableObjectId: owner.durableObjectId, reads };
    },
    async run<A>(method: string, read: () => A | Promise<A>): Promise<A> {
      if (!active) {
        const registration = { ...owner, registrationId: crypto.randomUUID() };
        active = {
          registration,
          counts: new Map(),
          grant: withCatalog(catalog =>
            catalog.registerReleaseUse(registration),
          ),
        };
      }
      const use = active;
      use.counts.set(method, (use.counts.get(method) ?? 0) + 1);
      try {
        await use.grant;
        return await read();
      } finally {
        const remaining = (use.counts.get(method) ?? 1) - 1;
        if (remaining) use.counts.set(method, remaining);
        else use.counts.delete(method);
        if (use.counts.size === 0) {
          active = undefined;
          await withCatalog(catalog =>
            catalog.releaseReleaseUse(use.registration),
          );
        }
      }
    },
  };
}
