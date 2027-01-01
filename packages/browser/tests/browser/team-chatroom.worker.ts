import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';

import { memberTeamSession } from '../../../system-worker/tests/team-chatroom-identity/memberTeamSession.ts';
import { moderatorTeamSession } from '../../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';

const member = new URL(import.meta.url).searchParams.has('member');
if (!member) {
  // Only disconnect Bob. Forward every frame, including the challenged push, unmodified.
  const channel = new BroadcastChannel('team-network');
  const pushes: unknown[] = [];
  let expired = 0;
  let dropNextPatch = false;
  let interruptRecovery = false;
  let disconnect: (() => void) | undefined;
  globalThis.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      if (this.url.includes('/ws-aggregate-session-commands')) {
        disconnect = () => this.close(1000, 'offline');
      }
      this.addEventListener('message', event => {
        if (!dropNextPatch || typeof event.data !== 'string') return;
        if (JSON.parse(event.data).type !== 'livePatch') return;
        dropNextPatch = false;
        event.stopImmediatePropagation();
        channel.postMessage('dropped-live-patch');
      });
      this.addEventListener('close', event => {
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
      channel.postMessage({ pushes, expired });
    } else if (
      data === 'drop-next-patch' ||
      data === 'interrupt-next-recovery'
    ) {
      dropNextPatch = true;
      interruptRecovery = data === 'interrupt-next-recovery';
      channel.postMessage('drop-next-patch-armed');
    } else if (data === 'offline') {
      Object.defineProperty(navigator, 'onLine', {
        value: false,
        configurable: true,
      });
      disconnect?.();
    } else if (data === 'online') {
      Reflect.deleteProperty(navigator, 'onLine');
      channel.postMessage('reconnected');
    }
  };
}
makeSharedWorker({
  sessionDefinition: member ? memberTeamSession : moderatorTeamSession,
  sqliteWasmUrl: new URL('../../dist/sqlite.wasm', import.meta.url).href,
});
