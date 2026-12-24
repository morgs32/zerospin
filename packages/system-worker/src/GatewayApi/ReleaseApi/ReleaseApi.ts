import type { IReleaseApiRpc } from '@zerospin/core/systemApi/IReleaseApiRpc';
import { RpcTarget } from 'capnweb';

import type { IServiceVersionRepo } from '../../ServiceVersionRepo/types.js';

/** Only the SDK gateway issues a capability. Calls to the pinned release return data. */
export async function releaseApi(
  repo: Pick<IServiceVersionRepo, 'getReleaseApiMethods' | 'readReleaseApi'>,
): Promise<IReleaseApiRpc>;
export async function releaseApi(
  repo: Pick<IServiceVersionRepo, 'getReleaseApiMethods' | 'readReleaseApi'>,
): Promise<unknown> {
  class ReleaseApi extends RpcTarget {}
  for (const method of await repo.getReleaseApiMethods()) {
    Object.defineProperty(ReleaseApi.prototype, method, {
      async value(input: unknown) {
        const reply = await repo.readReleaseApi(method, input);
        return { result: reply.result };
      },
    });
  }
  return new ReleaseApi();
}
