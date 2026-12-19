import { makeAggregateSharedWorkerRoutingKey } from '@zerospin/browser/AggregateNode/aggregateNodeRequest';
import {
  aggregateSessionDiscovery,
  aggregateStorageLock,
} from '@zerospin/browser/AggregateNode/aggregateSessionDiscovery';
import { subscribeToAggregateRetirement } from '@zerospin/browser/AggregateNode/clearAggregateJournals';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import {
  readConnectedUser,
  selectConnectedUser,
} from '@zerospin/browser/connectedUser';
import { makeAggregateNodeNamespace } from '@zerospin/browser/Node/nodeStorageNamespaces';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  connect,
  inspect,
  invalidateHostRecovery,
  observeHostRecovery,
  prepare,
  prepareAggregateRecovery,
  setHostTicketsHeld,
  type IAggregateHostPrepared,
} from '../aggregate-host.browser';
import * as bundledWorker from '../aggregate-host.worker?sharedworker&url';
import {
  makePublicAggregate,
  verifyAggregateHostIdentityIsolation,
  verifyAggregatePublicDiscovery,
  verifyAggregatePublicRecovery,
  waitForReplica,
} from '../aggregate-public.browser';

export async function retainIncrement() {
  const prepared = await prepare(crypto.randomUUID());
  const client = await connect(prepared, bundledWorker.default);
  try {
    await client.retain(1);
  } finally {
    await client.close();
  }
  return inspect(prepared);
}

async function setAccess(prepared: IAggregateHostPrepared, failure?: string) {
  const cache = await caches.open('zerospin-actor-check');
  const { apiUrl } = prepared.request;
  if (failure) await cache.put(apiUrl, new Response(failure));
  else await cache.delete(apiUrl);
}

async function retained(prepared: IAggregateHostPrepared) {
  return (await indexedDB.databases()).some(
    db => db.name === prepared.namespace,
  );
}

export async function deniedAccess(
  phase:
    | 'credentials'
    | 'http'
    | 'socket'
    | 'replay'
    | 'recovery'
    | 'interrupted',
) {
  const id = crypto.randomUUID();
  const apiUrl = `https://plan283-production-access-${phase}-${id}.invalid`;
  const prepared = await prepare(id, apiUrl);
  const { request, aggregateId, revision } = prepared;
  const observer = observeHostRecovery(request.apiUrl);
  if (phase === 'interrupted') {
    // A new claims identity has installed its baseline but cannot yet resume offline.
    prepared.claims.memberId += '-other';
    const definition = await makeAggregateNodeDefinition(
      request,
      prepared.claims,
      aggregateId,
    );
    prepared.key = await sessionKey(definition.identity);
    prepared.namespace = makeAggregateNodeNamespace(prepared.key);
    const first = makePublicAggregate(prepared, bundledWorker.default);
    const opening = first.initialize().catch(() => undefined);
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'resume'),
    );
    await first.dispose();
    await opening;
    const discovered = await aggregateSessionDiscovery.find(
      request,
      aggregateId,
      revision,
    );
    if (
      !(await retained(prepared)) ||
      discovered.claims.memberId === prepared.claims.memberId
    ) {
      throw new Error(
        'Interrupted attachment published its unverified baseline for offline use',
      );
    }
    await setAccess(prepared, 'session-access-revoked');
  }
  const session = makePublicAggregate(
    prepared,
    bundledWorker.default,
    phase === 'credentials'
      ? () => Effect.fail(makeZerospinError('session-access-revoked'))
      : undefined,
  );
  try {
    await session.initialize().catch(() => undefined);
    if (phase === 'recovery') {
      const channel = new BroadcastChannel(
        'zerospin-plan283:' + new URL(request.apiUrl).hostname,
      );
      channel.postMessage({ type: 'drop-socket', worker: false });
      channel.close();
      await observer.waitFor(() =>
        observer.events.some(event => event.type === 'access-unavailable'),
      );
      if (!(await retained(prepared))) {
        throw new Error('Policy outage erased pending work');
      }
      await observer.waitFor(() =>
        observer.events.some(event => event.type === 'session-access-revoked'),
      );
      await new Promise<void>(resolve => {
        if (session.store.getState().status === 'failed') return resolve();
        const stop = session.store.subscribe(state => {
          if (state.status === 'failed') {
            stop();
            resolve();
          }
        });
      });
    }
    const failure = session.store.getState().failure?.code;
    await session.dispose();
    // Recovery signals failure before the last SQLite handle closes.
    const reference = await makeAggregateSharedWorkerRoutingKey(
      request,
      aggregateId,
    );
    await navigator.locks.request(
      aggregateStorageLock(reference, prepared.claims.userId),
      () => undefined,
    );
    const offline = await aggregateSessionDiscovery
      .find(request, aggregateId, revision)
      .then(
        () => true,
        error => error.code,
      );
    return { failure, offline, retained: await retained(prepared) };
  } finally {
    observer.close();
    await session.dispose();
  }
}

export async function queueOffline(id: string) {
  const prepared = await prepare(
    id,
    `https://plan283-production-access-open-${id}.invalid`,
  );
  const offline = await connect(prepared, bundledWorker.default);
  try {
    await offline.retain(1);
  } finally {
    await offline.close();
  }
  // The check on disposal is inconclusive on this device. Leave the original paused.
  const online = makePublicAggregate(prepared, bundledWorker.default);
  await online.initialize();
  await setAccess(prepared, 'session-access-unavailable');
  await online.dispose();
  return prepared;
}

export async function resumeAfterRegrant(prepared: IAggregateHostPrepared) {
  await setAccess(prepared);
  const observer = observeHostRecovery(prepared.request.apiUrl);
  const current = await connect(prepared, bundledWorker.default, {
    ...prepared.attachment,
    offline: false,
  });
  try {
    await current.api.setPushPaused({ pushPaused: false });
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'push'),
    );
    return (
      observer.events.some(
        event => event.type === 'resume' && event.nodeId === prepared.nodeId,
      ) &&
      observer.events.some(
        event =>
          event.type === 'push' &&
          event.nodeId === prepared.nodeId &&
          event.pushIndex === 1,
      )
    );
  } finally {
    observer.close();
    await current.close();
  }
}

export async function regrant(
  development: boolean,
  id: string = crypto.randomUUID(),
) {
  const prepared = await prepare(
    id,
    development
      ? `https://zerospin.qrk.localhost/__zerospin-test__/plan283-dev-reset-access-${id}`
      : `https://plan283-production-access-open-${id}.invalid`,
  );
  const { request, claims, aggregateId, revision } = prepared;
  if (request.lock.origin.kind !== 'actor') throw new Error('Expected Actor');
  const settings = {
    ...request,
    lock: {
      ...request.lock,
      origin: { ...request.lock.origin, actorName: 'settings' },
    },
  };
  await aggregateSessionDiscovery.remember(
    settings,
    claims,
    aggregateId,
    revision,
    0,
  );
  const observer = observeHostRecovery(request.apiUrl);
  const queued = await connect(prepared, bundledWorker.default);
  await queued.retain(1);
  await queued.close();
  await setAccess(prepared, 'session-access-revoked');
  const denied = makePublicAggregate(prepared, bundledWorker.default);
  await denied.initialize().catch(() => undefined);
  await denied.dispose();
  const removed = !(await retained(prepared));
  const cleanup = await (
    await caches.open('zerospin-actor-cleanup')
  ).match(request.apiUrl);
  await setAccess(prepared);
  const fresh = makePublicAggregate(prepared, bundledWorker.default);
  try {
    await fresh.initialize();
    const state = fresh.store.getState();
    if (state.status !== 'ready') {
      throw new Error(JSON.stringify(state.failure));
    }
    await observer.waitFor(() =>
      observer.events.some(e => e.type === 'resume'),
    );
    const nodeId = state.nodeState?.nodeId;
    const settingsIdentity = await aggregateSessionDiscovery.find(
      settings,
      aggregateId,
      revision,
    );
    const snapshots = observer.events.filter(
      event => event.type === 'snapshot',
    );
    return {
      removed,
      settings: settingsIdentity.claims.userId === claims.userId,
      cleanup: cleanup ? await cleanup.json() : null,
      userId: claims.userId,
      aggregateId,
      fresh: !!nodeId && nodeId !== prepared.nodeId,
      snapshot:
        snapshots.length === (development ? 1 : 2) &&
        snapshots.every(e => e.nodeId === nodeId),
      resumed: observer.events.some(
        e => e.type === 'resume' && e.nodeId === nodeId,
      ),
      registered: observer.events.some(
        e => e.type === 'register-new' && e.nodeId === nodeId,
      ),
      pushed: observer.events.some(e => e.type === 'push'),
      selection: (await readConnectedUser()).revision === revision,
    };
  } finally {
    observer.close();
    await fresh.dispose();
  }
}

let tab: ReturnType<typeof makePublicAggregate>;
export async function openTab(input?: IAggregateHostPrepared) {
  const id = crypto.randomUUID();
  const prepared =
    input ??
    (await prepare(id, `https://plan283-production-access-tabs-${id}.invalid`));
  await setAccess(prepared);
  tab = makePublicAggregate(prepared, bundledWorker.default);
  await tab.initialize();
  if (tab.store.getState().status !== 'ready') {
    throw new Error('Tab did not attach');
  }
  return prepared;
}

export async function disposeTab(
  prepared: IAggregateHostPrepared,
  failure?: string,
) {
  await setAccess(prepared, failure);
  const observed = observeHostRecovery(prepared.request.apiUrl);
  const write = tab.getLocalStorageWriter();
  const files = await caches.open('zerospin-actor-files');
  const file =
    prepared.request.apiUrl +
    '/' +
    prepared.claims.userId +
    '/' +
    prepared.aggregateId;
  await write(() => files.put(file, new Response('saved')));
  await files.put(file + '-other', new Response('other'));
  const key = `aggregate:${prepared.key}.0:${prepared.nodeId}:sesn_pending:1`;
  localStorage.setItem(key, 'pending');
  localStorage.setItem(key.replace('.0:', '.1:'), 'fresh');
  try {
    await tab.dispose();
    await observed.waitFor(() =>
      observed.events.some(e => e.type === 'ticket'),
    );
    return {
      lateWrite: await write(async () => true).catch(() => false),
      file: !!(await files.match(file)),
      otherFile: !!(await files.match(file + '-other')),
      retained: await retained(prepared),
      old: localStorage.getItem(key),
      fresh: localStorage.getItem(key.replace('.0:', '.1:')),
      selection: (await readConnectedUser()).userId === prepared.claims.userId,
    };
  } finally {
    observed.close();
  }
}

export async function readTab() {
  const state = tab.store.getState();
  return {
    status: state.status,
    failure: state.failure?.code,
    nodeId: state.nodeState?.nodeId,
  };
}

export async function offlinePeer() {
  const prepared = await openTab();
  const peer = await connect(prepared, bundledWorker.default);
  await setAccess(prepared, 'session-access-revoked');
  await peer.close();
  const status = tab.store.getState().failure?.code;
  await tab.dispose();
  return { status, retained: await retained(prepared) };
}

// Pause the first view at its final asynchronous check, before the tab has a selected key.
export async function delayedView() {
  const prepared = await openTab();
  const old = makePublicAggregate(prepared, bundledWorker.default);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const publish = aggregateSessionDiscovery.publish;
  const denial = Promise.withResolvers<boolean>();
  const unsubscribe = subscribeToAggregateRetirement(notice => {
    if (notice.keys.includes(prepared.key)) denial.resolve(true);
  });
  const timeout = setTimeout(() => denial.resolve(false), 5000);
  let initialized = false;
  const stop = old.onInitialized(() => {
    initialized = true;
  });
  try {
    aggregateSessionDiscovery.publish = async (...args) => {
      aggregateSessionDiscovery.publish = publish;
      entered.resolve();
      await release.promise;
      return publish(...args);
    };
    const opening = old.initialize().catch(() => undefined);
    await entered.promise;
    await setAccess(prepared, 'session-access-revoked');
    const disposing = tab.dispose();
    const revoked = await denial.promise;
    if (!revoked) {
      throw new Error('Peer denial did not retire the unpublished view');
    }
    release.resolve();
    await Promise.all([opening, disposing]);
    return { initialized, retained: await retained(prepared) };
  } finally {
    release.resolve();
    aggregateSessionDiscovery.publish = publish;
    stop();
    clearTimeout(timeout);
    unsubscribe();
    await old.dispose();
    await tab.dispose();
  }
}

// The live owner can replace its producer without replacing the SharedWorker runtime.
export async function delayedDisposal() {
  const id = crypto.randomUUID();
  const prepared = await openTab(
    await prepare(id, `https://plan283-production-live-access-${id}.invalid`),
  );
  const { apiUrl } = prepared.request;
  const peer = makePublicAggregate(prepared, bundledWorker.default);
  const observer = observeHostRecovery(apiUrl);
  try {
    await peer.initialize();
    setHostTicketsHeld(apiUrl, true);
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'tickets-held'),
    );
    await setAccess(prepared, 'session-access-revoked');
    let detached = false;
    const disposing = tab.dispose().finally(() => {
      detached = true;
    });
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'answer-held'),
    );
    await setAccess(prepared);
    invalidateHostRecovery(apiUrl);
    await observer.waitFor(() =>
      observer.events.some(
        event => event.type === 'resume' && event.nodeId !== prepared.nodeId,
      ),
    );
    // A sent resume precedes local publication. Release the old denial only
    // after the peer has installed the new producer and can stage again.
    await waitForReplica(peer, () => {
      const state = peer.store.getState();
      return (
        state.status === 'ready' && state.nodeState?.nodeId !== prepared.nodeId
      );
    });
    if (detached) {
      throw new Error(
        'The disposal check expired before the replacement became ready',
      );
    }
    setHostTicketsHeld(apiUrl, false);
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'session-access-revoked'),
    );
    await disposing;
    return {
      retained: await retained(prepared),
      status: peer.store.getState().status,
    };
  } finally {
    setHostTicketsHeld(apiUrl, false);
    observer.close();
    await tab.dispose();
    await peer.dispose();
  }
}

export async function lateResponse(
  answer: 'denied' | 'allowed' | 'changed-user',
) {
  const prepared = await openTab();
  const { request } = prepared;
  const old = makePublicAggregate(prepared, bundledWorker.default);
  const observer = observeHostRecovery(request.apiUrl);
  const write = tab.getLocalStorageWriter();
  try {
    setHostTicketsHeld(request.apiUrl, true);
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'tickets-held'),
    );
    if (answer !== 'allowed') {
      await setAccess(prepared, 'session-access-revoked');
    }
    const opening = old.initialize().catch(() => undefined);
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'answer-held'),
    );
    if (answer === 'changed-user') {
      await selectConnectedUser('another-user');
    } else {
      await setAccess(prepared, 'session-access-revoked');
      await tab.dispose();
      await setAccess(prepared);
      // Simulate a journal left on disk when the last Window missed the broadcast.
      const stale =
        'aggregate:' + prepared.key + '.0:' + prepared.nodeId + ':sesn_lost:1';
      const newer = stale.replace('.0:', '.1:');
      localStorage.setItem(stale, 'old');
      localStorage.setItem(newer, 'new');
      await tab.initialize();
      if (
        localStorage.getItem(stale) !== null ||
        localStorage.getItem(newer) !== 'new'
      ) {
        throw new Error(
          'Missed retirement left stale journal entries or cleared the replacement',
        );
      }
      if (await write(async () => true).catch(() => false)) {
        throw new Error('An upload crossed a same-session regrant');
      }
    }
    setHostTicketsHeld(request.apiUrl, false);
    await opening;
    const replacement = tab.store.getState();
    const cleanup = await (
      await caches.open('zerospin-actor-cleanup')
    ).match(request.apiUrl);
    return {
      ready: old.store.getState().status === 'ready',
      replaced:
        replacement.status === 'ready' &&
        replacement.nodeState?.nodeId !== prepared.nodeId,
      retained: await retained(prepared),
      cleanup: !!cleanup,
    };
  } finally {
    setHostTicketsHeld(request.apiUrl, false);
    observer.close();
    await old.dispose();
    await tab.dispose();
  }
}

export async function checkHistory(mode: 'preserve' | 'reset' | 'live-reset') {
  const prepared = await prepareAggregateRecovery(
    crypto.randomUUID(),
    mode,
    mode === 'preserve' ? 'production' : 'dev',
  );
  const result = await verifyAggregatePublicRecovery(
    prepared,
    bundledWorker.default,
  );
  return result.mode;
}

export async function checkIdentity() {
  const id = crypto.randomUUID();
  const prepared = await prepare(
    id,
    `https://plan283-production-discovery-${id}.invalid`,
  );
  await verifyAggregatePublicDiscovery(prepared, bundledWorker.default);
  return verifyAggregateHostIdentityIsolation(prepared, bundledWorker.default);
}
