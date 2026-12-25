import { makeSharedWorker } from '@zerospin/browser/makeSharedWorker';

import { memberTeamSession } from '../../../system-worker/tests/team-chatroom-identity/memberTeamSession.ts';
import { moderatorTeamSession } from '../../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';

const member = new URL(import.meta.url).searchParams.has('member');
if (!member) {
  // Only disconnect Bob. Forward every frame, including the challenged push, unmodified.
  const channel = new BroadcastChannel('team-network');
  const pushes: unknown[] = [];
  let expired = 0;
  let disconnect: (() => void) | undefined;
  globalThis.WebSocket = class extends WebSocket {
    constructor(url: string | URL, protocols?: string | string[]) {
      super(url, protocols);
      if (this.url.includes('/ws-aggregate-session-commands')) {
        disconnect = () => this.close(1000, 'offline');
      }
      this.addEventListener('close', event => {
        if (event.code === 4001 && event.reason === 'session-access-expired') {
          expired++;
        }
      });
    }

    override send(data: string | Blob | ArrayBuffer | ArrayBufferView) {
      Reflect.apply(super.send, this, [data]);
      if (
        typeof data === 'string' &&
        this.url.includes('/ws-aggregate-session-commands')
      ) {
        const frame = JSON.parse(data);
        if (frame.type === 'pushAggregateCommand') {
          const { nodeId, pushIndex, contractVersion, payload } = frame.command;
          pushes.push({ nodeId, pushIndex, contractVersion, payload });
        }
      }
    }
  };
  channel.onmessage = ({ data }) => {
    if (data === 'observations') {
      channel.postMessage({ pushes, expired });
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
