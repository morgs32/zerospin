import { type IServiceHistoryEntry } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { makeNodeSnapshotRequestSchema } from '@zerospin/core/Node/NodeSnapshotRequestSchema';
import type { IServiceNodeStream } from '@zerospin/core/Node/types';
import type {
  IServiceNodeState,
  ServiceNode,
} from '@zerospin/core/ServiceNode/ServiceNode';
import { ServiceNodeCommandSchema } from '@zerospin/core/ServiceNode/ServiceNodeCommandSchema';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import { RpcTarget, type RpcStub } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { decodeHistoryRequest } from '../commandHistory/decodeHistoryRequest.ts';
import {
  historyReaders,
  type IHistorySink,
} from '../commandHistory/historyStream.ts';
import type { makeHistoryPageReader } from '../commandHistory/readHistoryPage.ts';
import { BrowserRpc } from '../Node/BrowserRpc.ts';
import { BrowserSessionPushPausedSchema } from '../Node/BrowserSessionPushPausedSchema.ts';
import {
  makeBrowserSessionSubscription,
  type IBrowserNodeSink,
} from '../Node/makeBrowserSessionSubscription.ts';
import type { makeNodeAttachment } from '../Node/makeNodeAttachment.ts';
import { makeNodeCommandInterests } from '../Node/makeNodeCommandInterests.ts';
import { nodeRpcErrorFor } from '../Node/nodeRpcErrorFor.ts';
import { makeOutboxSubscriber } from '../outbox/makeOutboxSubscriber.ts';

import { dispose } from './dispose/dispose.ts';
import { pushNow } from './pushNow/pushNow.ts';
import { receiveCommandRows } from './receiveCommandRows.ts';
import { resume } from './resume/resume.ts';
import type { ServiceNodeSynchronization } from './ServiceNodeSynchronization.ts';
import { setPushPaused } from './setPushPaused/setPushPaused.ts';
import { snapshot } from './snapshot/snapshot.ts';
import { subscribe } from './subscribe/subscribe.ts';

const SubscriptionSchema = Schema.Struct({
  ...makeNodeSnapshotRequestSchema(ServiceNodeCommandSchema).fields,
  sessionId: makeAbbreviationIdSchema('sesn'),
});

export class ServiceBrowserSessionApi extends RpcTarget {
  #node: ServiceNode;
  #synchronization: Pick<
    ServiceNodeSynchronization,
    'push' | 'resume' | 'pushProgram' | 'resumeProgram' | 'history'
  >;
  #deliveryGeneration = 0;
  #beforeDetach: ((lostPort: boolean) => Promise<void>) | undefined;
  #disposal: Promise<void> | undefined;
  #notifySignOut: ((state: IServiceNodeState) => Promise<void>) | undefined;
  readonly #interests = makeNodeCommandInterests<IServiceNodeCommand>();
  readonly #subscription = makeBrowserSessionSubscription();
  readonly #attachment: ReturnType<typeof makeNodeAttachment>;

  constructor(
    node: ServiceNode,
    synchronization: Pick<
      ServiceNodeSynchronization,
      'push' | 'resume' | 'pushProgram' | 'resumeProgram' | 'history'
    >,
    attachment: ReturnType<typeof makeNodeAttachment>,
    beforeDetach?: (lostPort: boolean) => Promise<void>,
    private readonly historyPage?: ReturnType<
      typeof makeHistoryPageReader<IServiceHistoryEntry>
    >,
  ) {
    super();
    this.#node = node;
    attachment.own(() => this.#readers.dispose());
    this.#synchronization = synchronization;
    this.#attachment = attachment;
    this.#beforeDetach = beforeDetach;
    attachment.own(() => {
      this.#notifySignOut = undefined;
      this.#subscription.dispose();
    });
  }

  #check() {
    this.#attachment.check();
  }

  readonly #readers = historyReaders<IServiceHistoryEntry>();

  async subscribeHistory(input: unknown, sink: RpcStub<IHistorySink>) {
    this.#check();
    if (!this.historyPage) throw makeZerospinError('node-tab-detached');
    return this.#readers.subscribe(
      input,
      sink,
      this.historyPage,
      this.#synchronization.history,
    );
  }

  async unsubscribeHistory(id: unknown) {
    this.#readers.unsubscribe(id);
  }

  async readHistorySubmissions() {
    this.#check();
    await this.#attachment.checkSelection();
    const rows = await this.#node.readHistorySubmissions();
    await this.#attachment.checkSelection();
    this.#check();
    return rows;
  }

  async readHistoryPage(input: unknown, cached: boolean) {
    await this.#attachment.checkSelection();
    this.#check();
    if (!this.historyPage) throw makeZerospinError('node-tab-detached');
    const { request, cached: fromCache } = await decodeHistoryRequest(
      input,
      cached,
    );
    const page = await this.historyPage.read(request, fromCache);
    await this.#attachment.checkSelection();
    if (!page) return null;
    const head = page.commands[0];
    const originals = await this.#node.readHistorySubmissions({
      ids: page.commands.map(row => row.id),
      ...(request.beforeActorCommandIndex === undefined
        ? { after: head?.serviceIndex ?? 0 }
        : {}),
    });
    await this.#attachment.checkSelection();
    this.#check();
    return { ...page, originals };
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
      schema: ServiceNodeCommandSchema,
      check,
      receive: async rows => {
        await this.#attachment.checkSelection();
        check();
        this.#interests.add(rows);
        await receiveCommandRows({
          rows,
          expectedNodeId,
          node: this.#node,
          check,
          synchronization: this.#synchronization,
        });
      },
    });
  }

  async subscribe(input: unknown, sink: RpcStub<IServiceBrowserSink>) {
    await this.#attachment.checkSelection();
    this.#check();
    return BrowserRpc.run(
      Schema.decodeUnknownEffect(SubscriptionSchema)(input, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'node-snapshot-pending-ids-invalid',
          prefix: 'Invalid ServiceBrowserSessionApi.subscribe request',
        }),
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
              this.#notifySignOut = notify;
            },
          }),
        ),
      ),
    );
  }

  /** Acknowledge identity revocation through the existing sink before retiring its capability. */
  async notifySignedOut() {
    const notify = this.#notifySignOut;
    if (notify === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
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
          timer = setTimeout(resolve, 1000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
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

  [Symbol.dispose]() {
    if (!this.#beforeDetach) this.#attachment.dispose();
    else void this.#close(true).catch(() => undefined);
  }
}
export type IServiceBrowserSessionApi = Pick<
  ServiceBrowserSessionApi,
  | 'subscribeHistory'
  | 'unsubscribeHistory'
  | 'readHistoryPage'
  | 'readHistorySubmissions'
  | 'snapshot'
  | 'getStagedCommandSubscriber'
  | 'subscribe'
  | 'pushNow'
  | 'resume'
  | 'setPushPaused'
  | 'dispose'
>;

export type IServiceViewRequest = typeof SubscriptionSchema.Type;

export type IServiceBrowserSink = IBrowserNodeSink<IServiceNodeStream> & {
  state(state: IServiceNodeState): Promise<void>;
};
