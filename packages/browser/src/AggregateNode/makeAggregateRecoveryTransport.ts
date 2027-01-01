import type { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import type { IAggregateSocketServerMessage } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeZerospinError } from '@zerospin/error';

type IAggregateAttachment = Parameters<AggregateNode['reconcile']>[0];

type IResourceReply = Extract<
  IAggregateSocketServerMessage,
  { type: 'resourcePage' }
>;
type IPushReply = Extract<
  IAggregateSocketServerMessage,
  { type: 'pushResolutions' }
>;
type IReply = IResourceReply | IPushReply;

/** The Repo replies in order. Route page replies before the ordered delivery queue. */
export function makeAggregateRecoveryTransport(
  socket: Pick<WebSocket, 'send'>,
) {
  let pending:
    | {
        type: IReply['type'];
        resolve(reply: IReply): void;
        reject(error: unknown): void;
      }
    | undefined;
  let closed: { error: unknown } | undefined;

  async function read(type: IReply['type'], request: object) {
    if (closed) throw closed.error;
    if (pending) throw makeZerospinError('node-subscription-message-invalid');
    const reply = Promise.withResolvers<IReply>();
    pending = { type, resolve: reply.resolve, reject: reply.reject };
    try {
      socket.send(JSON.stringify(request));
      const response = await reply.promise;
      if (response.type !== type) {
        throw makeZerospinError('node-subscription-message-invalid');
      }
      return response;
    } finally {
      pending = undefined;
    }
  }

  const readResourceChanges: IAggregateAttachment['readResourceChanges'] =
    async request => {
      const reply = await read('resourcePage', {
        type: 'readResourceChanges',
        request,
      });
      if (reply.type !== 'resourcePage') {
        throw makeZerospinError('node-subscription-message-invalid');
      }
      return reply.page;
    };
  const readPushResolutions: IAggregateAttachment['readPushResolutions'] =
    async request => {
      const reply = await read('pushResolutions', {
        type: 'readPushResolutions',
        ...request,
      });
      if (reply.type !== 'pushResolutions') {
        throw makeZerospinError('node-subscription-message-invalid');
      }
      const { type: _type, ...page } = reply;
      return page;
    };

  return {
    readResourceChanges,
    readPushResolutions,
    receive(reply: IReply) {
      if (pending?.type !== reply.type) {
        throw makeZerospinError('node-subscription-message-invalid');
      }
      pending.resolve(reply);
    },
    reject(error: unknown) {
      pending?.reject(error);
    },
    close(error: unknown) {
      // A close can arrive while the Node is still capturing its local checkpoint.
      closed ??= { error };
      pending?.reject(closed.error);
    },
    get waiting() {
      return pending !== undefined;
    },
  };
}
