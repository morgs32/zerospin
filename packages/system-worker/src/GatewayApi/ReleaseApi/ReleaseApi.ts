import type { IReleaseApiRpc } from '@zerospin/core/systemApi/IReleaseApiRpc';
import { RpcTarget } from 'capnweb';

import type { IServiceVersionRepo } from '../../ServiceVersionRepo/types.js';

/** Only the SDK gateway issues a capability. Calls to the pinned release return data. */
export function releaseApi(
  repo: Pick<IServiceVersionRepo, 'readReleaseApi'>,
  methods: readonly string[],
): IReleaseApiRpc;
export function releaseApi(
  repo: Pick<IServiceVersionRepo, 'readReleaseApi'>,
  methods: readonly string[],
): unknown {
  class ReleaseApi extends RpcTarget {}
  for (const method of methods) {
    Object.defineProperty(ReleaseApi.prototype, method, {
      async value(input: unknown) {
        const reply = await repo.readReleaseApi(method, input);
        return { result: reply.result };
      },
    });
  }
  return new ReleaseApi();
}
