import type { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import type { IServiceSocketServerMessage } from '@zerospin/core/serviceSession/ServiceSocketProtocolSchema';
import { makeZerospinError } from '@zerospin/error';

type IServiceAttachment = Parameters<ServiceNode['reconcile']>[0];

type IResourceReply = Extract<
  IServiceSocketServerMessage,
  { type: 'resourcePage' }
>;
type IPushReply = Extract<
  IServiceSocketServerMessage,
  { type: 'pushResolutions' }
>;
type IReply = IResourceReply | IPushReply;

/** The Repo replies in order. Route page replies before the ordered delivery queue. */
export function makeServiceRecoveryTransport(socket: Pick<WebSocket, 'send'>) {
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
    const timeout = setTimeout(
      () => reply.reject(makeZerospinError('node-subscription-timeout')),
      15000,
    );
    try {
      socket.send(JSON.stringify(request));
      const response = await reply.promise;
      if (response.type !== type) {
        throw makeZerospinError('node-subscription-message-invalid');
      }
      return response;
    } finally {
      clearTimeout(timeout);
      pending = undefined;
    }
  }

  const readResourceChanges: IServiceAttachment['readResourceChanges'] =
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
  const readPushResolutions: IServiceAttachment['readPushResolutions'] =
    async request => {
      const reply = await read('pushResolutions', {
        type: 'readPushResolutions',
        ...request,
      });
      if (reply.type !== 'pushResolutions') {
        throw makeZerospinError('node-subscription-message-invalid');
      }
      return reply.page;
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
      if (!pending) {
        throw makeZerospinError('node-subscription-message-invalid');
      }
      pending.reject(error);
    },
    close(error: unknown) {
      // A close can arrive while the Node is still capturing its local checkpoint.
      closed ??= { error };
      pending?.reject(closed.error);
    },
  };
}
