import { makeZerospinError, type IAnyError } from '@zerospin/error';
import type * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import {
  discoveryTransaction,
  readDiscoveryValue,
} from './Node/makeDiscoveryTransaction.ts';

export interface IConnectedUserAuth {
  readonly userId: string;
  getCredentials(): Effect.Effect<unknown, IAnyError>;
}

export interface IConnectedUserBinding {
  readonly userId: string;
  readonly revision: number;
  readonly getCredentials?: IConnectedUserAuth['getCredentials'];
}

const selectionSchema = Schema.Struct({
  userId: Schema.NullOr(Schema.NonEmptyString),
  revision: Schema.Number,
});
export type IConnectedUserSelection = typeof selectionSchema.Type;

export async function readUserSelection(
  tx: IDBTransaction,
): Promise<IConnectedUserSelection> {
  const stored = await readDiscoveryValue(tx.objectStore('user'), 'selection');
  return stored === undefined
    ? { userId: null, revision: 0 }
    : Schema.decodeUnknownSync(selectionSchema)(stored);
}

export function readConnectedUser() {
  return discoveryTransaction(['user'], 'readonly', readUserSelection);
}

export function assertSelectedRevision(
  selection: IConnectedUserSelection,
  revision: number,
) {
  if (selection.userId === null || selection.revision !== revision) {
    throw makeZerospinError('node-authentication-cancelled');
  }
}

// Keep synchronous publication inside the read transaction. A concurrent selection write
// either wins first and cancels publication, or waits until this operation has published.
export function withConnectedUserRevision(
  revision: number,
  publish: () => void,
) {
  return discoveryTransaction(['user'], 'readonly', async tx => {
    assertSelectedRevision(await readUserSelection(tx), revision);
    publish();
  });
}

const listeners = new Set<() => void>();
let channel: BroadcastChannel | undefined;
const broadcastName = 'zerospin:connected-user';

function notify() {
  for (const listener of listeners) listener();
}

function restorePage(event: PageTransitionEvent) {
  if (event.persisted) notify();
}

export function subscribeConnectedUser(listener: () => void) {
  listeners.add(listener);
  if (!channel) {
    channel = new BroadcastChannel(broadcastName);
    channel.onmessage = notify;
    if (typeof window !== 'undefined') {
      window.addEventListener('pageshow', restorePage);
    }
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      channel?.close();
      channel = undefined;
      if (typeof window !== 'undefined') {
        window.removeEventListener('pageshow', restorePage);
      }
    }
  };
}

async function changeSelection(userId: string | null) {
  const { selection, changed } = await discoveryTransaction(
    ['user', 'references'],
    'readwrite',
    async tx => {
      const saved = await readUserSelection(tx);
      if (saved.userId === userId) {
        return { selection: saved, changed: false };
      }
      const selection = { userId, revision: saved.revision + 1 };
      tx.objectStore('user').put(selection, 'selection');
      tx.objectStore('references').clear();
      return { selection, changed: true };
    },
  );
  if (changed) {
    const sender = channel ?? new BroadcastChannel(broadcastName);
    sender.postMessage(selection.revision);
    if (!channel) sender.close();
    notify();
  }
  return selection;
}

export function selectConnectedUser(userId: string) {
  return changeSelection(
    Schema.decodeUnknownSync(Schema.NonEmptyString)(userId),
  );
}

export async function clearConnectedUser(): Promise<void> {
  await changeSelection(null);
}
