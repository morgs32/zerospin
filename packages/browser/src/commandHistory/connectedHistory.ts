import { makeZerospinError } from '@zerospin/error';

import { restoreRpcError } from '../Node/publicRpcError.ts';

import type { IHistoryConnection } from './types.ts';

type IAttachment = {
  [K in keyof IHistoryConnection]: (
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
    readHistoryPage: (request, cached) =>
      read(attachment => attachment.readHistoryPage(request, cached)),
    readHistorySubmissions: () =>
      read(attachment => attachment.readHistorySubmissions()),
  };
}
