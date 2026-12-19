import type {
  AggregateNode,
  IAggregateNodeState,
} from '@zerospin/core/AggregateNode/AggregateNode';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { makeNodeSnapshotRequestSchema } from '@zerospin/core/Node/NodeSnapshotRequestSchema';
import { makeZerospinError } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import { RpcTarget, type RpcStub } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { BrowserRpc } from '../Node/BrowserRpc.ts';
import { BrowserSessionPushPausedSchema } from '../Node/BrowserSessionPushPausedSchema.ts';
import { makeBrowserSessionSubscription } from '../Node/makeBrowserSessionSubscription.ts';
import type { makeNodeAttachment } from '../Node/makeNodeAttachment.ts';
import { makeNodeCommandInterests } from '../Node/makeNodeCommandInterests.ts';
import { nodeRpcErrorFor } from '../Node/nodeRpcErrorFor.ts';
import { makeOutboxSubscriber } from '../outbox/makeOutboxSubscriber.ts';

import type { AggregateNodeSynchronization } from './AggregateNodeSynchronization.ts';
import { dispose } from './dispose/dispose.ts';
import { pushNow } from './pushNow/pushNow.ts';
import { receiveCommandRows } from './receiveCommandRows.ts';
import { resume } from './resume/resume.ts';
import { setPushPaused } from './setPushPaused/setPushPaused.ts';
import { snapshot } from './snapshot/snapshot.ts';
import { subscribe } from './subscribe/subscribe.ts';
const SubscriptionSchema = makeNodeSnapshotRequestSchema(
  AggregateNodeCommandSchema,
);
const ConnectedSubscriptionSchema = Schema.Struct({
  ...SubscriptionSchema.fields,
  sessionId: makeAbbreviationIdSchema('sesn'),
});

export class AggregateBrowserSessionApi extends RpcTarget {
  #node: AggregateNode;
  #synchronization: Pick<
    AggregateNodeSynchronization,
    'push' | 'resume' | 'pushProgram' | 'resumeProgram'
  >;
  #deliveryGeneration = 0;
  #beforeDetach: ((lostPort: boolean) => Promise<void>) | undefined;
  #disposal: Promise<void> | undefined;
  #signOutNotification:
    | ((state: IAggregateNodeState) => Promise<void>)
    | undefined;
  readonly #interests = makeNodeCommandInterests<IAggregateNodeCommand>();
  readonly #subscription = makeBrowserSessionSubscription();
  readonly #attachment: ReturnType<typeof makeNodeAttachment>;

  constructor(
    node: AggregateNode,
    synchronization: Pick<
      AggregateNodeSynchronization,
      'push' | 'resume' | 'pushProgram' | 'resumeProgram'
    >,
    attachment: ReturnType<typeof makeNodeAttachment>,
    beforeDetach?: (lostPort: boolean) => Promise<void>,
  ) {
    super();
    this.#node = node;
    this.#synchronization = synchronization;
    this.#attachment = attachment;
    this.#beforeDetach = beforeDetach;
    attachment.own(() => this.#subscription.dispose());
  }

  #check() {
    this.#attachment.check();
  }

  async snapshot(input: unknown = {}) {
    await this.#attachment.checkSelection();
    return BrowserRpc.run(
      snapshot({ input, node: this.#node, check: () => this.#check() }).pipe(
        Effect.map(view => ({
          ...view,
          state: this.#subscription.stateForSession(view.state),
        })),
      ),
    );
  }

  getStagedCommandSubscriber(input: unknown) {
    this.#check();
    const expectedNodeId = Schema.decodeUnknownSync(Schema.NonEmptyString)(
      input,
    );
    const generation = this.#deliveryGeneration;
    const check = () => {
      this.#check();
      if (generation !== this.#deliveryGeneration) {
        throw makeZerospinError('outbox-source-replaced');
      }
    };
    return makeOutboxSubscriber({
      schema: AggregateNodeCommandSchema,
      check,
      receive: async rows => {
        await this.#attachment.checkSelection();
        this.#interests.add(rows);
        const receipts = await receiveCommandRows({
          rows,
          expectedNodeId,
          node: this.#node,
          check,
          synchronization: this.#synchronization,
        });
        this.#interests.retained(receipts);
        return receipts;
      },
    });
  }

  async subscribe(
    input: unknown,
    sink: RpcStub<Required<Parameters<AggregateNode['subscribe']>[1]>>,
  ) {
    await this.#attachment.checkSelection();
    return BrowserRpc.run(
      Effect.try({
        try: () => {
          this.#check();
          const { sessionId, ...request } = Schema.decodeUnknownSync(
            ConnectedSubscriptionSchema,
          )(input, { onExcessProperty: 'error' });
          this.#subscription.bindSession(sessionId);
          return request;
        },
        catch: nodeRpcErrorFor(['node-signed-out', 'node-tab-detached']),
      }).pipe(
        Effect.flatMap(request =>
          subscribe({
            request,
            interests: this.#interests,
            sink,
            node: this.#node,
            subscription: this.#subscription,
            check: () => this.#check(),
            isCurrent: this.#attachment.isCurrent,
            isDetached: this.#attachment.isDetached,
            onReset: () => {
              this.#deliveryGeneration += 1;
            },
            registerSignOutNotification: notify => {
              this.#signOutNotification = notify;
            },
          }),
        ),
      ),
    );
  }

  async pushNow() {
    await this.#attachment.checkSelection();
    return BrowserRpc.run(
      pushNow({
        synchronization: this.#synchronization,
        check: () => this.#check(),
      }),
    );
  }

  async resume() {
    await this.#attachment.checkSelection();
    return BrowserRpc.run(
      resume({
        synchronization: this.#synchronization,
        check: () => this.#check(),
      }),
    );
  }

  async setPushPaused(input: unknown) {
    await this.#attachment.checkSelection();
    return BrowserRpc.run(
      Effect.try({
        try: () => {
          this.#check();
          return Schema.decodeUnknownSync(BrowserSessionPushPausedSchema)(
            input,
            {
              onExcessProperty: 'error',
            },
          );
        },
        catch: nodeRpcErrorFor(['node-signed-out', 'node-tab-detached']),
      }).pipe(
        Effect.flatMap(({ pushPaused }) =>
          setPushPaused({
            pushPaused,
            node: this.#node,
            synchronization: this.#synchronization,
            check: () => this.#check(),
          }),
        ),
      ),
    );
  }

  async dispose() {
    return this.#close(false);
  }

  #close(lostPort: boolean) {
    return (this.#disposal ??= BrowserRpc.run(
      dispose({
        dispose: async () => {
          try {
            await this.#beforeDetach?.(lostPort);
          } finally {
            this.#attachment.dispose();
          }
        },
      }),
    ));
  }

  ownAttachment(release: () => void) {
    this.#attachment.own(release);
  }

  async notifySignedOut() {
    const notify = this.#signOutNotification;
    if (notify === undefined) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        (async () => {
          const snapshot = await this.#node.snapshot({ authoritative: true });
          await notify({
            ...snapshot.state,
            nodeId: snapshot.metadata.nodeId,
            nodeIndex: snapshot.nodeIndex,
            pushIndex: snapshot.pushIndex,
            admittedThroughPushIndex:
              snapshot.metadata.admittedThroughPushIndex,
            outcomeIndex: snapshot.outcomeIndex,
            pushPaused: snapshot.metadata.pushPaused,
          });
        })(),
        new Promise<void>(resolve => {
          timeout = setTimeout(resolve, 1000);
        }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  [Symbol.dispose]() {
    if (!this.#beforeDetach) this.#attachment.dispose();
    else void this.#close(true).catch(() => undefined);
  }
}
export type IAggregateBrowserSessionApi = Pick<
  AggregateBrowserSessionApi,
  | 'snapshot'
  | 'getStagedCommandSubscriber'
  | 'subscribe'
  | 'pushNow'
  | 'resume'
  | 'setPushPaused'
  | 'dispose'
>;

export type IAggregateViewRequest = typeof SubscriptionSchema.Type;
