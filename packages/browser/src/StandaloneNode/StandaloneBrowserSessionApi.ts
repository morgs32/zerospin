import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { HistoryRequestSchema } from '@zerospin/core/commandHistory/CommandHistorySchema';
import { makeNodeSnapshotRequestSchema } from '@zerospin/core/Node/NodeSnapshotRequestSchema';
import type { IAggregateNodeStream } from '@zerospin/core/Node/types';
import type { StandaloneAggregateNode } from '@zerospin/core/StandaloneNode/StandaloneAggregateNode';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import { RpcTarget, type RpcStub } from 'capnweb';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { BrowserRpc } from '../Node/BrowserRpc.ts';
import { BrowserSessionPushPausedSchema } from '../Node/BrowserSessionPushPausedSchema.ts';
import {
  makeBrowserSessionSubscription,
  type IBrowserNodeSink,
} from '../Node/makeBrowserSessionSubscription.ts';
import { makeNodeCommandInterests } from '../Node/makeNodeCommandInterests.ts';
import { nodeRpcErrorFor } from '../Node/nodeRpcErrorFor.ts';
import { makeOutboxSubscriber } from '../outbox/makeOutboxSubscriber.ts';

import { dispose } from './dispose/dispose.ts';
import type { makeStandaloneWorkerRuntime } from './makeStandaloneWorkerRuntime.ts';
import { receiveCommandRows } from './receiveCommandRows.ts';
import type { encodeStandaloneClaims } from './standaloneIdentity.ts';
import { subscribe } from './subscribe/subscribe.ts';

export type IStandaloneSessionAttachment = {
  node: StandaloneAggregateNode;
  boundNodeId: Awaited<
    ReturnType<StandaloneAggregateNode['snapshot']>
  >['metadata']['nodeId'];
  claims: ReturnType<typeof encodeStandaloneClaims>['encoded'];
};

const SubscriptionSchema = Schema.Struct({
  ...makeNodeSnapshotRequestSchema(AggregateNodeCommandSchema).fields,
  sessionId: makeAbbreviationIdSchema('sesn'),
});
const controlFailure = nodeRpcErrorFor([
  'node-tab-detached',
  'standalone-capability-stale',
]);

export class StandaloneBrowserSessionApi extends RpcTarget {
  private closed = false;
  readonly #interests = makeNodeCommandInterests<IAggregateNodeCommand>();
  private readonly subscription = makeBrowserSessionSubscription();

  constructor(
    private attachment: IStandaloneSessionAttachment,
    private drain: () => ReturnType<
      ReturnType<typeof makeStandaloneWorkerRuntime>['drainProgram']
    >,
    private push: (
      expectedNodeId: string,
    ) => ReturnType<
      ReturnType<typeof makeStandaloneWorkerRuntime>['pushProgram']
    >,
    private releaseSession: () => void,
  ) {
    super();
  }

  private check() {
    if (this.closed) throw makeZerospinError('node-tab-detached');
  }
  readonly #stagedCommandSubscriber = makeOutboxSubscriber({
    schema: AggregateNodeCommandSchema,
    check: () => this.check(),
    receive: rows =>
      receiveCommandRows({
        rows,
        interests: this.#interests,
        attachment: this.attachment,
        check: () => this.check(),
        drain: () => BrowserRpc.run(this.drain()),
      }),
  });

  getStagedCommandSubscriber(input: unknown) {
    this.check();
    const expectedNodeId = Schema.decodeUnknownSync(Schema.NonEmptyString)(
      input,
    );
    if (expectedNodeId !== this.attachment.boundNodeId) {
      throw makeZerospinError('outbox-source-replaced');
    }
    return this.#stagedCommandSubscriber;
  }

  async subscribe(input: unknown, sink: RpcStub<IStandaloneBrowserSink>) {
    this.check();
    return BrowserRpc.run(
      Schema.decodeUnknownEffect(SubscriptionSchema)(input, {
        onExcessProperty: 'error',
      }).pipe(
        mapParseError({
          code: 'node-snapshot-pending-ids-invalid',
          prefix: 'Invalid StandaloneBrowserSessionApi.subscribe request',
        }),
        Effect.flatMap(request =>
          subscribe({
            request,
            interests: this.#interests,
            sink,
            attachment: this.attachment,
            subscription: this.subscription,
            check: () => this.check(),
            assertCurrent: () => this.readCurrentMetadata(),
          }),
        ),
      ),
    );
  }

  private async readCurrentMetadata() {
    this.check();
    const metadata = await this.attachment.node.readMetadata();
    this.check();
    if (metadata.nodeId !== this.attachment.boundNodeId) {
      throw makeZerospinError('standalone-capability-stale');
    }
    return metadata;
  }

  async readHistoryPage(input: unknown) {
    this.check();
    const { node, boundNodeId, claims } = this.attachment;
    const page = Schema.decodeUnknownSync(HistoryRequestSchema)(input, {
      onExcessProperty: 'error',
    });
    const history = await node.readHistory({
      expectedNodeId: boundNodeId,
      claims,
      page,
    });
    this.check();
    return history;
  }

  async readHistorySubmissions() {
    this.check();
    const { node, boundNodeId, claims } = this.attachment;
    const history = await node.readHistory({
      expectedNodeId: boundNodeId,
      claims,
    });
    this.check();
    return history.commands;
  }

  async getPushPaused() {
    return BrowserRpc.run(
      Effect.tryPromise({
        try: async () => (await this.readCurrentMetadata()).pushPaused,
        catch: controlFailure,
      }),
    );
  }

  async setPushPaused(input: unknown) {
    return BrowserRpc.run(
      Effect.try({
        try: () => {
          this.check();
          return Schema.decodeUnknownSync(BrowserSessionPushPausedSchema)(
            input,
            {
              onExcessProperty: 'error',
            },
          );
        },
        catch: controlFailure,
      }).pipe(
        Effect.flatMap(({ pushPaused }) =>
          Effect.tryPromise({
            try: async () => {
              await this.attachment.node.setPushPaused(
                pushPaused,
                this.attachment.boundNodeId,
              );
              if (!pushPaused) {
                void BrowserRpc.run(this.drain()).catch(() => undefined);
              }
            },
            catch: controlFailure,
          }),
        ),
      ),
    );
  }

  async pushNow() {
    return BrowserRpc.run(
      Effect.try({
        try: () => this.check(),
        catch: controlFailure,
      }).pipe(Effect.flatMap(() => this.push(this.attachment.boundNodeId))),
    );
  }

  async dispose() {
    return BrowserRpc.run(dispose({ dispose: () => this[Symbol.dispose]() }));
  }

  [Symbol.dispose]() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.subscription.dispose();
    } finally {
      this.releaseSession();
    }
  }
}

export type IStandaloneBrowserSessionApi = Pick<
  StandaloneBrowserSessionApi,
  | 'readHistoryPage'
  | 'readHistorySubmissions'
  | 'getStagedCommandSubscriber'
  | 'subscribe'
  | 'getPushPaused'
  | 'setPushPaused'
  | 'pushNow'
  | 'dispose'
>;

export type IStandaloneViewRequest = typeof SubscriptionSchema.Type;

export type IStandaloneBrowserSink = IBrowserNodeSink<IAggregateNodeStream>;
