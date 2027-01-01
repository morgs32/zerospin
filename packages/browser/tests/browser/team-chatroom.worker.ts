import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';
import type { AggregateResourcePageSchema } from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';

import { memberTeamSession } from '../../../system-worker/tests/team-chatroom-identity/memberTeamSession.ts';
import { moderatorTeamSession } from '../../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';

const member = new URL(import.meta.url).searchParams.has('member');
const channel = new BroadcastChannel(
  member ? 'team-peer-network' : 'team-network',
);
const ranges: unknown[] = [];
const resourceRequests: unknown[] = [];
const pages: unknown[] = [];
const outcomeRequests: unknown[] = [];
const outcomes: unknown[] = [];
let sockets = 0;
let closed = 0;
let pendingEvaluations = 0;
let disconnectAfterDrop = false;
Object.assign(globalThis, {
  observeTeamBrowserMessageEvaluation(messageId: string) {
    if (messageId === 'msg_pending_recovery') pendingEvaluations++;
  },
});
const pushes: unknown[] = [];
let expired = 0;
let dropNextPatch = false;
let interruptRecovery = false;
let holdResourceContinuation = false;
let sendResourceContinuation: (() => void) | undefined;
let disconnect: (() => void) | undefined;
function goOffline() {
  Object.defineProperty(navigator, 'onLine', {
    value: false,
    configurable: true,
  });
  disconnect?.();
}

globalThis.WebSocket = class extends WebSocket {
  constructor(url: string | URL, protocols?: string | string[]) {
    super(url, protocols);
    if (!this.url.includes('/ws-aggregate-session-commands')) return;
    sockets++;
    disconnect = () => this.close(1000, 'offline');
    this.addEventListener('message', event => {
      if (typeof event.data !== 'string') return;
      const frame = JSON.parse(event.data);
      if (frame.type === 'resourcePage') {
        const {
          cursor,
          checkpoint,
          rows,
        }: typeof AggregateResourcePageSchema.Encoded = frame.page;
        pages.push({
          cursor,
          checkpoint,
          rowCount: rows.length,
          stagedRecoveryMember: rows.find(
            row => row.resourceId === 'mem_user_recovery_102',
          ),
        });
      }
      if (frame.type === 'pushResolutions') outcomes.push(frame);
      if (frame.type !== 'livePatch') return;
      const { from, through, delta, resolutions } = frame;
      ranges.push({
        from: from.aggregateIndex,
        through: through.aggregateIndex,
        deleted: delta.deleted.length,
        upserted: delta.upserted.length,
        resolutions,
      });
      if (!dropNextPatch) return;
      dropNextPatch = false;
      event.stopImmediatePropagation();
      if (disconnectAfterDrop) goOffline();
      channel.postMessage('dropped-live-patch');
    });
    this.addEventListener('close', event => {
      closed++;
      if (event.code === 4001 && event.reason === 'session-access-expired') {
        expired++;
      }
    });
  }

  override send(data: string | Blob | ArrayBuffer | ArrayBufferView) {
    if (
      typeof data === 'string' &&
      this.url.includes('/ws-aggregate-session-commands')
    ) {
      const frame = JSON.parse(data);
      if (frame.type === 'readResourceChanges') {
        resourceRequests.push(frame.request);
        if (holdResourceContinuation && frame.request.cursor) {
          holdResourceContinuation = false;
          sendResourceContinuation = () => super.send(data);
          channel.postMessage('resource-continuation-held');
          return;
        }
      }
      if (frame.type === 'readPushResolutions') outcomeRequests.push(frame);
      if (interruptRecovery && frame.type === 'readResourceChanges') {
        interruptRecovery = false;
        this.close(4000, 'test recovery interruption');
        return;
      }
      if (frame.type === 'pushAggregateCommand') {
        const { nodeId, pushIndex, contractVersion, payload } = frame.command;
        pushes.push({ nodeId, pushIndex, contractVersion, payload });
      }
    }
    Reflect.apply(super.send, this, [data]);
  }
};
channel.onmessage = ({ data }) => {
  if (data === 'observations') {
    channel.postMessage({
      pushes,
      expired,
      sockets,
      closed,
      ranges,
      resourceRequests,
      pages,
      outcomeRequests,
      outcomes,
      pendingEvaluations,
    });
  } else if (
    data === 'drop-next-patch' ||
    data === 'interrupt-next-recovery' ||
    data === 'disconnect-after-drop'
  ) {
    dropNextPatch = true;
    disconnectAfterDrop = data === 'disconnect-after-drop';
    interruptRecovery = data === 'interrupt-next-recovery';
    channel.postMessage('drop-next-patch-armed');
  } else if (data === 'hold-resource-continuation') {
    holdResourceContinuation = true;
    channel.postMessage('resource-hold-armed');
  } else if (data === 'release-resource-continuation') {
    const send = sendResourceContinuation;
    sendResourceContinuation = undefined;
    send?.();
  } else if (data === 'offline') {
    goOffline();
  } else if (data === 'online') {
    Reflect.deleteProperty(navigator, 'onLine');
    channel.postMessage('reconnected');
  }
};

makeSharedWorker({
  sessionDefinition: member ? memberTeamSession : moderatorTeamSession,
  sqliteWasmUrl: new URL('../../dist/sqlite.wasm', import.meta.url).href,
});
