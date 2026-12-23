import type {
  AggregateNode,
  IAggregateNodeState,
} from '@zerospin/core/AggregateNode/AggregateNode';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import type { IAggregateNodeStream } from '@zerospin/core/Node/types';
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
  IAggregateBrowserSink,
  IAggregateViewRequest,
} from '../AggregateBrowserSessionApi.ts';

/** Replace the retained sink and gate Node deliveries by the live attachment. */
export const subscribe = makeFn('AggregateBrowserSessionApi.subscribe')(
  function* (props: {
    request: IAggregateViewRequest;
    interests: ReturnType<
      typeof makeNodeCommandInterests<IAggregateNodeCommand>
    >;
    sink: RpcStub<IAggregateBrowserSink>;
    node: Pick<AggregateNode, 'subscribe'>;
    subscription: ReturnType<typeof makeBrowserSessionSubscription>;
    check(): void;
    isCurrent(): boolean;
    isDetached(): boolean;
    onReset(): void;
    registerSignOutNotification(
      notify: (state: IAggregateNodeState) => Promise<void>,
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
              makeBrowserNodeSubscriber<IAggregateNodeStream>({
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
