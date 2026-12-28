import { makeZerospinError } from '@zerospin/error';
import { RpcStub } from 'capnweb';

import { restoreRpcError } from '../Node/publicRpcError.ts';

import type { IHistorySink } from './historyStream.ts';
import type { IHistoryConnection } from './types.ts';

type IAttachment = {
  subscribeHistory(
    input: { id: string; through: number; limit: number },
    sink: RpcStub<IHistorySink>,
  ): PromiseLike<void>;
  unsubscribeHistory(id: string): PromiseLike<void>;
} & {
  [K in 'readHistoryPage' | 'readHistorySubmissions']: (
    ...args: Parameters<IHistoryConnection[K]>
  ) => PromiseLike<Awaited<ReturnType<IHistoryConnection[K]>>>;
};

/** A replacement connection must never receive the previous attachment's reply. */
export function connectedHistory(
  current: () => IAttachment | null,
): IHistoryConnection {
  async function read<T>(
    operation: (attachment: IAttachment) => PromiseLike<T>,
  ) {
    const attachment = current();
    if (!attachment) throw makeZerospinError('node-tab-detached');
    const result = await Promise.resolve(operation(attachment)).catch(
      restoreRpcError,
    );
    if (attachment !== current()) throw makeZerospinError('node-tab-detached');
    return result;
  }
  return {
    subscribeHistory(through, limit, deliver, failed) {
      const attachment = current();
      if (!attachment) {
        failed(makeZerospinError('node-tab-detached'));
        return () => {};
      }
      const id = crypto.randomUUID();
      let active = true;
      const sink = new RpcStub<IHistorySink>({
        async command(row) {
          if (active && current() === attachment) deliver(row);
        },
      });
      void Promise.resolve(
        attachment.subscribeHistory({ id, through, limit }, sink),
      ).catch(error => {
        if (active) failed(error);
      });
      return () => {
        active = false;
        sink[Symbol.dispose]();
        if (attachment === current()) {
          void Promise.resolve(attachment.unsubscribeHistory(id)).catch(
            () => undefined,
          );
        }
      };
    },
    readHistoryPage: (request, cached) =>
      read(attachment => attachment.readHistoryPage(request, cached)),
    readHistorySubmissions: () =>
      read(attachment => attachment.readHistorySubmissions()),
  };
}
