import type { IServiceNodeStream } from '@zerospin/core/Node/types';
import type {
  IServiceNodeState,
  ServiceNode,
} from '@zerospin/core/ServiceNode/ServiceNode';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';
import { makeFn } from '@zerospin/logger';
import type { RpcStub } from 'capnweb';
import * as Effect from 'effect/Effect';

import { makeBrowserNodeSubscriber } from '../../Node/makeBrowserNodeSubscriber.ts';
import type { makeBrowserSessionSubscription } from '../../Node/makeBrowserSessionSubscription.ts';
import type { makeNodeCommandInterests } from '../../Node/makeNodeCommandInterests.ts';
import {
  nodeRpcErrorFor,
  snapshotFailureCodes,
} from '../../Node/nodeRpcErrorFor.ts';
import type {
  IServiceBrowserSink,
  IServiceViewRequest,
} from '../ServiceBrowserSessionApi.ts';

/** Replace the retained sink and gate Node deliveries by the live attachment. */
export const subscribe = makeFn('ServiceBrowserSessionApi.subscribe')(
  function* (props: {
    request: IServiceViewRequest;
    interests: ReturnType<typeof makeNodeCommandInterests<IServiceNodeCommand>>;
    sink: RpcStub<IServiceBrowserSink>;
    node: Pick<ServiceNode, 'subscribe'>;
    subscription: ReturnType<typeof makeBrowserSessionSubscription>;
    check(): void;
    isCurrent(): boolean;
    isDetached(): boolean;
    onReset(): void;
    registerSignOutNotification(
      notify: (state: IServiceNodeState) => Promise<void>,
    ): void;
  }) {
    const {
      request,
      interests,
      sink,
      node,
      subscription,
      check,
      isCurrent,
      isDetached,
      onReset,
      registerSignOutNotification,
    } = props;
    yield* Effect.tryPromise({
      try: async () => {
        check();
        subscription.bindSession(request.sessionId);
        interests.add(request.pendingCommands ?? []);
        await subscription.subscribe(
          request,
          () => sink.dup(),
          ({ sessionId }, retained, isActive, signal) => {
            registerSignOutNotification(async state => {
              if (isActive() && !isDetached()) {
                await retained.state(subscription.stateForSession(state));
              }
            });
            return node.subscribe(
              makeBrowserNodeSubscriber<IServiceNodeStream>({
                sessionId,
                interests,
                isCurrent: () => isActive() && isCurrent() && !isDetached(),
                onReset,
                reset: options => retained.reset(options),
                view: delivery => retained.view(delivery),
              }),
              signal,
            );
          },
        );
      },
      catch: nodeRpcErrorFor([
        'node-signed-out',
        'node-tab-detached',
        'node-subscription-session-mismatch',
        ...snapshotFailureCodes,
      ]),
    });
  },
);
