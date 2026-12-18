import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import type { IReleaseApi } from '@zerospin/core/declaration/releaseApi';
import type { IDb } from '@zerospin/core/drizzle/types';
import type { IAnyModels } from '@zerospin/core/models/types';
import type { IReleaseApiRpc } from '@zerospin/core/systemApi/IReleaseApiRpc';
import type { makePinnedReads } from '@zerospin/system-worker/SystemRepo/releaseUse/makePinnedReads';
import { RpcTarget } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { mapValues } from 'es-toolkit';

interface IReleaseApiProps {
  pinnedReads: ReturnType<typeof makePinnedReads>;
  methods?: readonly string[] | undefined;
  catchup?: Effect.Effect<void, unknown> | undefined;
  release: { api: IReleaseApi; models: IAnyModels };
  db: Pick<IDb, 'query'>;
  storage: Pick<DurableObjectStorage, 'transactionSync'>;
}

/** Capture one exact Repo and expose only methods declared on its release. */
export function makeReleaseApi(props: IReleaseApiProps): IReleaseApiRpc;
export function makeReleaseApi({
  release,
  pinnedReads,
  methods,
  catchup,
  db,
  storage,
}: IReleaseApiProps): unknown {
  class ReleaseApi extends RpcTarget {}
  mapValues(release.api, (method, name) => {
    if (methods && !methods.includes(name)) {
      return;
    }
    Object.defineProperty(ReleaseApi.prototype, name, {
      async value(input: unknown) {
        const args = Schema.decodeUnknownSync(method.input)(input);
        const { result } = await pinnedReads.run(name, async () => {
          if (catchup) await Effect.runPromise(catchup);
          return storage.transactionSync(() => {
            const reader = makeContractReadDb({ db, models: release.models });
            const result = Effect.runSync(
              Effect.match(method.execute(reader, args), {
                onSuccess: success => ({ _tag: 'Success' as const, success }),
                onFailure: failure => ({ _tag: 'Failure' as const, failure }),
              }),
            );
            return { result };
          });
        });
        return { result };
      },
    });
  });
  return new ReleaseApi();
}
