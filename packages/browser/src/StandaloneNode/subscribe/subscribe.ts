import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import type { IAggregateNodeStream } from '@zerospin/core/Node/types';
import { makeZerospinError } from '@zerospin/error';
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
  IStandaloneBrowserSink,
  IStandaloneSessionAttachment,
  IStandaloneViewRequest,
} from '../StandaloneBrowserSessionApi.ts';

/** Replace the retained sink after checking its bound Node, and send retained attachment claims. */
export const subscribe = makeFn('StandaloneBrowserSessionApi.subscribe')(
  function* (props: {
    request: IStandaloneViewRequest;
    interests: ReturnType<
      typeof makeNodeCommandInterests<IAggregateNodeCommand>
    >;
    sink: RpcStub<IStandaloneBrowserSink>;
    attachment: IStandaloneSessionAttachment;
    subscription: ReturnType<typeof makeBrowserSessionSubscription>;
    check(): void;
    assertCurrent(): Promise<unknown>;
    isClosed(): boolean;
  }) {
    const {
      request,
      interests,
      sink,
      attachment,
      subscription,
      check,
      assertCurrent,
      isClosed,
    } = props;
    yield* Effect.tryPromise({
      try: async () => {
        check();
        subscription.bindSession(request.sessionId);
        interests.add(request.pendingCommands ?? []);
        await subscription.subscribe(
          request,
          () => sink.dup(),
          async ({ sessionId }, retained, isActive, signal) => {
            await assertCurrent();
            return attachment.node.subscribe(
              makeBrowserNodeSubscriber<IAggregateNodeStream>({
                sessionId,
                interests,
                isCurrent: () => isActive() && !isClosed(),
                reset: options => retained.reset(options),
                view: delivery => {
                  if (delivery.metadata.nodeId !== attachment.boundNodeId) {
                    throw makeZerospinError('standalone-capability-stale');
                  }
                  return retained.view({
                    ...delivery,
                    identity: {
                      ...delivery.identity,
                      claims: attachment.claims,
                    },
                  });
                },
              }),
              signal,
            );
          },
        );
      },
      catch: nodeRpcErrorFor([
        'node-tab-detached',
        'standalone-capability-stale',
        'node-subscription-session-mismatch',
        ...snapshotFailureCodes,
      ]),
    });
  },
);
