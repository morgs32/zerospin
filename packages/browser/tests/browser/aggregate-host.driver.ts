import { RoutePattern } from '@remix-run/route-pattern';
import { makeAggregateSharedWorkerRoutingKey } from '@zerospin/browser/AggregateNode/aggregateNodeRequest';
import {
  aggregateSessionDiscovery,
  aggregateStorageLock,
} from '@zerospin/browser/AggregateNode/aggregateSessionDiscovery';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import {
  readConnectedUser,
  selectConnectedUser,
} from '@zerospin/browser/connectedUser';
import { makeConnectedAggregateSession } from '@zerospin/browser/makeConnectedAggregateSession';
import { makeConnectedServiceSession } from '@zerospin/browser/makeConnectedServiceSession';
import { makeStandaloneAggregateSession } from '@zerospin/browser/makeStandaloneAggregateSession';
import { closeNodeStorageOwner } from '@zerospin/browser/Node/closeNodeStorageOwner';
import {
  discoveryTransaction,
  readDiscoveryValue,
} from '@zerospin/browser/Node/makeDiscoveryTransaction';
import { makeNodeNamespaceLease } from '@zerospin/browser/Node/makeNodeNamespaceLease';
import {
  aggregateJournals,
  serviceJournals,
} from '@zerospin/browser/Node/nodeJournals';
import { makeAggregateNodeNamespace } from '@zerospin/browser/Node/nodeStorageNamespaces';
import { openWaSqliteNodeStorage } from '@zerospin/browser/Node/openWaSqliteNodeStorage';
import { makeServiceSharedWorkerRoutingKey } from '@zerospin/browser/ServiceNode/serviceNodeRequest';
import {
  serviceSessionDiscovery,
  serviceStorageLock,
} from '@zerospin/browser/ServiceNode/serviceSessionDiscovery';
import { makeStagedCommandJournal } from '@zerospin/browser/stagedCommandJournal/makeStagedCommandJournal';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { hashNodeValue, sessionKey } from '@zerospin/core/Node/sessionKey';
import { ServiceNodeCommandSchema } from '@zerospin/core/ServiceNode/ServiceNodeCommandSchema';
import { PublishableKey } from '@zerospin/core/services/PublishableKey';
import { ZerospinApiUrl } from '@zerospin/core/services/ZerospinApiUrl';
import { stageServiceSessionCommand } from '@zerospin/core/serviceSession/stageServiceSessionCommand';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Redacted from 'effect/Redacted';
import * as Schema from 'effect/Schema';

import { memberTeamSession } from '../../../system-worker/tests/team-chatroom-identity/memberTeamSession.ts';
import { moderatorTeamSession } from '../../../system-worker/tests/team-chatroom-identity/moderatorTeamSession.ts';
import {
  connect,
  definition as counterSession,
  inspect,
  models,
  observeHostRecovery,
  prepare,
  prepareAggregateRecovery,
  setHostTicketsHeld,
  sqliteWasmUrl,
  standaloneDefinition,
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
import { chatUserTeamSession } from '../chatUserTeamSession.ts';
import {
  connectServiceHost,
  inspectServiceHost,
  prepareServiceHost,
  prepareServiceRecovery,
  serviceHostDefinition,
  type IServiceHostPrepared,
} from '../service-host.browser';
import * as serviceWorker from '../service-host.worker?sharedworker&url';
import {
  makePublicService,
  verifyServiceHostIdentityIsolation,
} from '../service-public.browser';
import * as teamWorker from '../team-identity.worker?sharedworker&url';

export {
  previousCounter,
  previousCounterCleanup,
  previousService,
  previousTeam,
} from '../previous-session.browser.ts';

export async function openIsolationTab(previous?: IAggregateHostPrepared) {
  const id = previous?.runId ?? crypto.randomUUID();
  const prepared =
    previous ??
    (await prepare(id, `https://plan283-production-${id}.invalid`, false));
  const session = makePublicAggregate(
    prepared,
    `${bundledWorker.default}?isolation=${id}&empty`,
  );
  const channel = new BroadcastChannel(id);
  const held = Promise.withResolvers<void>();
  channel.onmessage = event => {
    if (event.data === 'held') held.resolve();
  };
  await session.initialize();
  return {
    prepared,
    session,
    channel,
    held: held.promise,
    stage: stageAggregateSessionCommand,
    wait: (index: number) =>
      waitForReplica(
        session,
        () => session.store.getState().nodeState?.pushIndex === index,
      ),
    read() {
      const { initialized } = session.store.getState();
      if (!initialized) throw new Error('Expected a ready counter Session');
      const db = makeContractReadDb({ db: initialized.db, models });
      const counters = session.runSync(db.findMany(models.counter));
      return [
        counters.length,
        counters.find(row => row.id === 'cnt_host')?.amount ?? null,
      ];
    },
    report() {
      return new Promise(resolve => {
        channel.onmessage = event => resolve(event.data);
        channel.postMessage('report');
      });
    },
  };
}

export async function openAggregateEdits(
  restart?: string,
  previous?: IAggregateHostPrepared,
) {
  const id = previous?.request.localAccountId ?? crypto.randomUUID();
  const prepared =
    previous ??
    (await prepare(
      id,
      `https://plan283-production-${id}.invalid`,
      restart !== undefined && restart !== 'conflict',
      restart !== 'conflict',
    ));
  const url = `${bundledWorker.default}?handoff=${id}${restart ? `&restart=${restart}` : ''}${prepared.seedCounter ? '' : '&empty'}`;
  const peer =
    restart === 'resident'
      ? await connect(prepared, url, { ...prepared.attachment, offline: false })
      : undefined;
  await peer?.api.setPushPaused({ pushPaused: false });
  const session = makePublicAggregate(prepared, url);
  const journal = makeStagedCommandJournal({
    prefix: 'aggregate',
    identityKey: aggregateJournals.journalKey(prepared.key, 0),
    nodeId: prepared.nodeId,
    decode: Schema.decodeUnknownSync(AggregateNodeCommandSchema),
  });
  return {
    session,
    prepared,
    stage: stageAggregateSessionCommand,
    ...(await observeEdits(
      id,
      session,
      journal,
      !!previous,
      peer,
      prepared.request.apiUrl,
    )),
  };
}

export async function openServiceEdits(
  restart?: string,
  previous?: IServiceHostPrepared,
) {
  const id = previous?.request.localAccountId ?? crypto.randomUUID();
  const prepared =
    previous ??
    (await prepareServiceHost(
      id,
      `https://plan283-production-${id}.invalid`,
      restart !== undefined && restart !== 'conflict',
    ));
  const url = `${serviceWorker.default}?handoff=${id}${restart ? `&restart=${restart}` : ''}`;
  const peer =
    restart === 'resident'
      ? await connectServiceHost(prepared, url, {
          request: prepared.request,
          userId: prepared.request.localAccountId,
          revision: prepared.revision,
          storageGeneration: 0,
          offline: false,
        })
      : undefined;
  const session = makePublicService(prepared, url);
  const journal = makeStagedCommandJournal({
    prefix: 'service',
    identityKey: prepared.sessionKey,
    nodeId: prepared.nodeId,
    decode: Schema.decodeUnknownSync(ServiceNodeCommandSchema),
  });
  return {
    session,
    prepared,
    stage: stageServiceSessionCommand,
    ...(await observeEdits(
      id,
      session,
      journal,
      !!previous,
      peer,
      prepared.request.apiUrl,
    )),
  };
}

export async function retainedPositions(
  namespace: string,
  domain?: 'Aggregate' | 'Service',
) {
  const lease = makeNodeNamespaceLease(namespace);
  await lease.ready;
  let storage: Awaited<ReturnType<typeof openWaSqliteNodeStorage>> | undefined;
  try {
    storage = await openWaSqliteNodeStorage({
      namespace,
      sqliteWasmUrl,
      create: false,
    });
    return await storage.db.values(
      domain === 'Aggregate'
        ? sql`SELECT nodeIndex, pushIndex, aggregateIndex FROM commands ORDER BY nodeIndex`
        : sql`SELECT nodeIndex, pushIndex FROM commands ORDER BY nodeIndex`,
    );
  } finally {
    await closeNodeStorageOwner({
      ...(storage === undefined ? {} : { storage }),
      namespace: lease,
    });
  }
}

async function observeEdits(
  id: string,
  session: ReturnType<typeof makePublicAggregate | typeof makePublicService>,
  journal: { read(): readonly { sessionIndex: number }[] },
  reopening: boolean,
  peer: { close(): Promise<void> } | undefined,
  apiUrl: string,
) {
  const observer = peer && observeHostRecovery(apiUrl);
  const snapshot = Promise.withResolvers<{
    workerId: string;
    nodeId: string;
    positions: number[][];
  }>();
  const channel = new BroadcastChannel(id);
  const handoffs: number[] = [];
  const failures: string[] = [];
  const unsubscribe = session.store.subscribe((state, previous) => {
    if (state.failure && state.failure !== previous.failure) {
      failures.push(state.failure.code);
    }
  });
  const events = new Map(
    [
      'held',
      'retained',
      'first',
      'second',
      'return',
      'third',
      'journal',
      'writerFirstInstalled',
      'peerOriginalInstalled',
      'originResolved',
      'recoveryResolved',
      'writerSnapshotReturned',
    ].map(key => [key, Promise.withResolvers<void>()] as const),
  );
  channel.onmessage = ({ data }) => {
    if (data?.workerId) {
      snapshot.resolve(data);
    } else if (typeof data === 'number') {
      handoffs.push(data);
      if (data === 3) events.get('return')?.resolve();
    } else {
      events.get(data)?.resolve();
    }
  };
  const wait = async (step: string) => {
    const event = events.get(step);
    if (!event) throw new Error('Unknown handoff step');
    const timeout = setTimeout(
      () =>
        event.reject(
          new Error(`Missing ${step} with handoffs ${handoffs.join(',')}`),
        ),
      5000,
    );
    try {
      await event.promise;
    } finally {
      clearTimeout(timeout);
    }
  };
  const ready = session.initialize();
  if (!reopening) await ready;
  else void ready.catch(snapshot.reject);
  return {
    wait,
    failures,
    snapshot: snapshot.promise,
    pushed: () =>
      observer?.waitFor(() =>
        observer.events.some(
          event => event.type === 'push' && event.pushIndex === 1,
        ),
      ),
    journal,
    async install() {
      channel.postMessage('install');
      await ready;
    },
    release(step: string) {
      channel.postMessage(step);
      return wait(step);
    },
    read() {
      const { status, initialized, nodeState } = session.store.getState();
      if (!initialized) {
        throw new Error('Session failed while installing coverage');
      }
      return {
        status,
        uncertainHandoffs: nodeState?.uncertainHandoffs,
        amount:
          initialized.db.values(sql`SELECT amount FROM counter`)[0]?.[0] ??
          null,
        positions: initialized.db.values(
          sql`SELECT nodeId, nodeIndex, pushIndex FROM commands ORDER BY sessionIndex`,
        ),
        journal: journal.read().map(command => command.sessionIndex),
        handoffs,
      };
    },
    async close() {
      unsubscribe();
      observer?.close();
      await peer?.close();
      for (const key of events.keys()) channel.postMessage(key);
      channel.close();
      return session.dispose();
    },
  };
}

export async function setAccess(
  prepared: { request: { apiUrl: string } },
  failure?: string,
) {
  const cache = await caches.open('zerospin-actor-check');
  const { apiUrl } = prepared.request;
  if (failure) await cache.put(apiUrl, new Response(failure));
  else await cache.delete(apiUrl);
}

export function revokeHostSocket(apiUrl: string) {
  const { hostname } = new URL(apiUrl);
  if (!hostname.startsWith('plan283-')) {
    throw new Error('Socket controls require a disposable backend origin');
  }
  const channel = new BroadcastChannel('zerospin-plan283:' + hostname);
  channel.postMessage({ type: 'revoke-socket', worker: false });
  channel.close();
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
    prepared.claims.identity.memberId += '-other';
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
      Schema.is(
        Schema.Struct({
          memberId: Schema.Literal(prepared.claims.identity.memberId),
        }),
      )(discovered.claims.identity)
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
      aggregateStorageLock(reference, prepared.request.localAccountId),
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
  try {
    await queued.retain(1);
  } finally {
    await queued.close();
  }
  const { commands, resources } = await inspect(prepared);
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
    const nodeId = state.nodeState?.nodeId;
    await observer.waitFor(() =>
      ['register-new', 'resume', 'resource-page'].every(type =>
        observer.events.some(
          event => event.type === type && event.nodeId === nodeId,
        ),
      ),
    );
    const settingsIdentity = await aggregateSessionDiscovery.find(
      settings,
      aggregateId,
      revision,
    );
    return {
      commands,
      resources,
      removed,
      settings: settingsIdentity.localAccountId === request.localAccountId,
      cleanup: cleanup ? await cleanup.json() : null,
      userId: request.localAccountId,
      aggregateId,
      fresh: !!nodeId && nodeId !== prepared.nodeId,
      recovered: observer.events.some(
        event => event.type === 'resource-page' && event.nodeId === nodeId,
      ),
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
    prepared.request.localAccountId +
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
      selection:
        (await readConnectedUser()).userId === prepared.request.localAccountId,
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

/*
 * 1. Hold the first disposal's allowed Actor answer.
 * 2. Revoke access and dispose again through the same online peer.
 * 3. Release the old answer and inspect the surviving tab.
 */
export async function offlinePeer() {
  const prepared = await openTab();
  const first = await connect(prepared, bundledWorker.default);
  const second = await connect(prepared, bundledWorker.default);
  const { apiUrl } = prepared.request;
  const observer = observeHostRecovery(apiUrl);
  try {
    // 1 — The first disposal has already passed authorization.
    setHostTicketsHeld(apiUrl, true);
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'tickets-held'),
    );
    const firstClose = first.close();
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'answer-held'),
    );
    // 2 — The second disposal needs a new decision.
    await setAccess(prepared, 'session-access-revoked');
    await second.close();
    const tickets = observer.events.filter(
      event => event.type === 'ticket',
    ).length;
    // 3 — The old answer cannot undo retirement.
    setHostTicketsHeld(apiUrl, false);
    await firstClose;
    const status = tab.store.getState().failure?.code;
    return { tickets, status, retained: await retained(prepared) };
  } finally {
    setHostTicketsHeld(apiUrl, false);
    observer.close();
    await first.close();
    await second.close();
    await tab.dispose();
  }
}

/*
 * 1. Damage non-ownership metadata on two users' discovery rows.
 * 2. Abort an unlink after finding a malformed matching key.
 * 3. Observe denial and check the affected user's database and journal.
 */
export async function damagedDiscovery() {
  const id = crypto.randomUUID();
  const prepared = await prepare(
    id,
    `https://plan283-production-access-discovery-${id}.invalid`,
  );
  const { request, aggregateId, claims, revision, key } = prepared;
  const reference = await makeAggregateSharedWorkerRoutingKey(
    request,
    aggregateId,
  );
  const scope = aggregateStorageLock(reference, request.localAccountId);
  const otherAccount = 'other-' + id;
  const other = await sessionKey(
    (
      await makeAggregateNodeDefinition(
        { ...request, localAccountId: otherAccount },
        claims,
        aggregateId,
      )
    ).identity,
  );
  const journal = 'aggregate:' + key + '.0:' + prepared.nodeId + ':sesn_lost:1';
  const otherJournal = journal.replace(key, other);
  // 1 — These records still identify each user and the same Actor.
  localStorage.setItem(journal, 'pending');
  localStorage.setItem(otherJournal, 'other');
  const damaged = {
    localAccountId: request.localAccountId,
    reference,
    claims,
    storageGeneration: 0,
    developmentStorage: null,
  };
  const invalid = 'invalid-' + id;
  await discoveryTransaction(['aggregates', 'user'], 'readwrite', async tx => {
    const entries = tx.objectStore('aggregates');
    entries.put(damaged, key);
    entries.put({ ...damaged, localAccountId: otherAccount }, other);
    entries.put(
      {
        localAccountId: request.localAccountId,
        reference,
        claims,
        storageGeneration: 0,
      },
      invalid,
    );
    tx.objectStore('user').put({ generation: 'invalid' }, scope);
  });
  const storageError = await aggregateSessionDiscovery
    .generation(reference, request.localAccountId)
    .catch(error => error.code);
  const entryError = await aggregateSessionDiscovery
    .find(request, aggregateId, revision)
    .catch(error => error.code);
  await discoveryTransaction(['user'], 'readwrite', async tx => {
    tx.objectStore('user').delete(scope);
  });
  // 2 — Invalid replacement evidence must never authorize deleting a repaired Node.
  const producer = prepared.namespace + ':replacement';
  await discoveryTransaction(['user'], 'readwrite', async tx => {
    tx.objectStore('user').put(-1, producer);
  });
  const invalidProducer = await aggregateSessionDiscovery
    .deny(prepared.attachment, reference, key, 0)
    .catch(error => error.code);
  await discoveryTransaction(['user'], 'readwrite', async tx => {
    tx.objectStore('user').delete(producer);
  });
  const aborted = await aggregateSessionDiscovery
    .deny(prepared.attachment, reference, invalid, 0)
    .catch(error => error.code);
  const preserved = await discoveryTransaction(
    ['aggregates'],
    'readwrite',
    async tx => {
      const entries = tx.objectStore('aggregates');
      const row = await readDiscoveryValue(entries, key);
      entries.delete(invalid);
      return !!row;
    },
  );
  // 3 — A current Actor denial must remove even an unreadable development history.
  await setAccess(prepared, 'session-access-revoked');
  const denied = makePublicAggregate(prepared, bundledWorker.default);
  try {
    await denied.initialize().catch(() => undefined);
  } finally {
    await denied.dispose();
  }
  await aggregateSessionDiscovery.generation(reference, request.localAccountId);
  const otherRow = await discoveryTransaction(['aggregates'], 'readonly', tx =>
    readDiscoveryValue(tx.objectStore('aggregates'), other),
  );
  return {
    storageError,
    invalidProducer,
    entryError,
    aborted,
    preserved,
    retained: await retained(prepared),
    journal: localStorage.getItem(journal),
    other: !!otherRow && localStorage.getItem(otherJournal) === 'other',
  };
}

// Pause the first view at its final asynchronous check, before the tab can install it.
export async function delayedView() {
  const id = crypto.randomUUID();
  const prepared = await prepare(
    id,
    `https://plan283-production-access-tabs-${id}.invalid`,
  );
  // Keep a peer attached without a subscription. Only the opening Session
  // can enter the publication barrier when another tab refreshes its proof.
  const peer = await connect(prepared, bundledWorker.default, {
    ...prepared.attachment,
    offline: false,
  });
  const old = makePublicAggregate(prepared, bundledWorker.default);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const publish = aggregateSessionDiscovery.publish;
  const denial = Promise.withResolvers<boolean>();
  const unsubscribe = aggregateJournals.subscribe(notice => {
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
    const disposing = peer.close();
    const revoked = await denial.promise;
    if (!revoked) {
      throw new Error('Peer denial did not retire the unpublished view');
    }
    release.resolve();
    await Promise.all([opening, disposing]);
    return {
      initialized,
      retained: await retained(prepared),
      failure: old.store.getState().failure?.code,
    };
  } finally {
    release.resolve();
    aggregateSessionDiscovery.publish = publish;
    stop();
    clearTimeout(timeout);
    unsubscribe();
    await old.dispose();
    await peer.close();
  }
}

async function waitForExclusiveLock(name: string) {
  const deadline = performance.now() + 4000;
  while (
    !(await navigator.locks.query()).pending?.some(
      lock => lock.name === name && lock.mode === 'exclusive',
    )
  ) {
    if (performance.now() > deadline) {
      throw new Error('No exclusive lock request for ' + name);
    }
  }
}

/*
 * 1. Hold a disposal or open denial, or queue cleanup behind the storage lock.
 * 2. Retire the producer on a separate current denial and drain the running write.
 * 3. Release the stale denial or storage lock and try both generations of writers.
 */
export async function delayedDenial(phase: 'disposal' | 'open' | 'lock') {
  const id = crypto.randomUUID();
  const prepared = await openTab(
    await prepare(id, `https://plan283-production-live-access-${id}.invalid`),
  );
  const { apiUrl } = prepared.request;
  const peer = makePublicAggregate(prepared, bundledWorker.default);
  const observer = observeHostRecovery(apiUrl);
  const opening = makePublicAggregate(prepared, bundledWorker.default);
  const retiring = makePublicAggregate(prepared, bundledWorker.default);
  const current = makePublicAggregate(prepared, bundledWorker.default);
  const release = Promise.withResolvers<void>();
  let saving: Promise<void> | undefined;
  try {
    await peer.initialize();
    await retiring.initialize();
    // 1 — Revoke access only for the delayed request.
    const write = peer.getLocalStorageWriter();
    setHostTicketsHeld(apiUrl, true);
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'tickets-held'),
    );
    await setAccess(prepared, 'session-access-revoked');
    let settled = false;
    const checking = (
      phase === 'disposal'
        ? tab.dispose()
        : opening.initialize().catch(() => undefined)
    ).finally(() => {
      settled = true;
    });
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'answer-held'),
    );
    const scope = aggregateStorageLock(
      await makeAggregateSharedWorkerRoutingKey(
        prepared.request,
        prepared.aggregateId,
      ),
      prepared.request.localAccountId,
    );
    if (phase === 'lock' || phase === 'open') {
      const entered = Promise.withResolvers<void>();
      const hold = async () => {
        entered.resolve();
        await release.promise;
      };
      saving =
        phase === 'lock'
          ? navigator.locks.request(scope, { mode: 'shared' }, hold)
          : write(hold);
      await entered.promise;
    }
    // A separate current denial retires the old producer while the stale answer waits.
    const retirement = retiring.dispose();
    if (saving) {
      await waitForExclusiveLock(scope);
      release.resolve();
      await saving;
    }
    await retirement;
    await setAccess(prepared);
    await current.initialize();
    await waitForReplica(current, () => {
      const state = current.store.getState();
      return (
        state.status === 'ready' && state.nodeState?.nodeId !== prepared.nodeId
      );
    });
    // 3 — Release the stale denial after the new producer is ready.
    if (settled) {
      throw new Error('The check expired before the replacement became ready');
    }
    setHostTicketsHeld(apiUrl, false);
    await observer.waitFor(() =>
      observer.events.some(event => event.type === 'session-access-revoked'),
    );
    release.resolve();
    await checking;
    const staleWrite = await write(async () => true).catch(() => false);
    const currentWrite =
      current.store.getState().status === 'ready' &&
      (await current
        .getLocalStorageWriter()(async () => true)
        .catch(() => false));
    const result = {
      retained: await retained(prepared),
      status: current.store.getState().status,
      staleWrite,
      currentWrite,
    };
    if (phase === 'disposal') {
      await setAccess(prepared, 'session-access-revoked');
      await current.dispose();
      if (await retained(prepared)) {
        throw new Error('Current denial ignored after repair');
      }
    }
    return result;
  } finally {
    release.resolve();
    setHostTicketsHeld(apiUrl, false);
    await saving;
    await opening.dispose();
    await retiring.dispose();
    await current.dispose();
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
  return verifyAggregatePublicRecovery(prepared, bundledWorker.default);
}

export async function checkServiceIdentity() {
  const id = crypto.randomUUID();
  const prepared = await prepareServiceHost(
    id,
    `https://plan283-production-discovery-${id}.invalid`,
  );
  return verifyServiceHostIdentityIsolation(prepared, serviceWorker.default);
}

export async function checkAggregateIdentity() {
  const id = crypto.randomUUID();
  const prepared = await prepare(
    id,
    `https://plan283-production-discovery-${id}.invalid`,
  );
  await verifyAggregatePublicDiscovery(prepared, bundledWorker.default);
  return verifyAggregateHostIdentityIsolation(prepared, bundledWorker.default);
}

export { observeHostRecovery };

async function expireWhileIdle(clockChannel: string | undefined) {
  if (!clockChannel) throw new Error('Expected the idle Session fixture');
  const channel = new BroadcastChannel(clockChannel);
  const expired = Promise.withResolvers<void>();
  channel.onmessage = () => expired.resolve();
  channel.postMessage('expire');
  await expired.promise;
  channel.close();
}

/** A fresh browser Session for every step forces restoration through persisted discovery. */
export async function openTeamChat(
  actor: 'member' | 'moderator',
  apiUrl: string,
  offline: boolean,
  assertion = 'bob-moderator',
  account?: string,
) {
  const clockChannel = assertion === 'idle' ? crypto.randomUUID() : undefined;
  const member = actor === 'member';
  const memberSession = account ? chatUserTeamSession : memberTeamSession;
  const definition = member ? memberSession : moderatorTeamSession;
  const userId = account ?? (member ? 'user_alice' : 'user_bob');
  const { revision } = await selectConnectedUser(userId);
  const session = makeConnectedAggregateSession({
    definition,
    aggregateId: 'red',
    connectedUser: offline
      ? { userId, revision }
      : {
          userId,
          revision,
          getCredentials: () =>
            assertion === 'unavailable'
              ? Effect.fail(makeZerospinError('node-credentials-unavailable'))
              : Effect.succeed(
                  member ? { token: 'alice-member' } : { assertion },
                ),
        },
    sharedWorkerUrl:
      teamWorker.default +
      '?actor=' +
      actor +
      (account ? '&senderKey=chatUserId' : '') +
      (clockChannel ? '&clock=' + clockChannel : ''),
    layer: Layer.merge(
      Layer.succeed(ZerospinApiUrl, apiUrl),
      Layer.succeed(PublishableKey, Redacted.make('pub_host')),
    ),
  });
  await session.initialize();
  return {
    session,
    stage: stageAggregateSessionCommand,
    setCredentialResponse(next: string) {
      assertion = next;
    },
    expireWhileIdle: () => expireWhileIdle(clockChannel),
    waitForRenewalFailure: (code: string) =>
      waitForReplica(session, () => {
        const { nodeState } = session.store.getState();
        return (
          nodeState?.failure?.code === code &&
          nodeState.authentication === 'unavailable'
        );
      }),
    waitForRetention: (pushIndex = 1) =>
      waitForReplica(
        session,
        () => session.store.getState().nodeState?.pushIndex === pushIndex,
      ),
    waitForOutcome: () =>
      waitForReplica(
        session,
        () => session.store.getState().nodeState?.outcomeIndex === 1,
      ),
    read() {
      const { initialized, nodeState } = session.store.getState();
      if (!initialized) throw new Error('Team Session was not initialized');
      const db = makeContractReadDb({
        db: initialized.db,
        models: definition.models,
      });
      const messages = session.runSync(db.findMany(definition.models.message));
      return {
        senders: messages.map(row => row.senderUserId),
        nodeId: nodeState?.nodeId,
        pushIndex: nodeState?.pushIndex,
        outcomeIndex: nodeState?.outcomeIndex,
        pending: nodeState?.uncertainHandoffs,
      };
    },
  };
}

export { setHostTicketsHeld };
export function observeServiceRetirement() {
  const retired = Promise.withResolvers<string>();
  const stop = serviceJournals.subscribe(({ keys }) => {
    if (keys[0]) retired.resolve(keys[0]);
  });
  return retired.promise.finally(stop);
}

export async function serviceAfterRepair(
  mode: 'corrupt-producer' | 'reset',
  id: string,
) {
  const prepared =
    mode === 'reset'
      ? await prepareServiceRecovery(id, mode, 'dev')
      : await prepareServiceHost(
          id,
          `https://plan283-production-repair-${id}.invalid`,
        );
  const { request, revision, sessionKey: key } = prepared;
  const scope = serviceStorageLock(
    await makeServiceSharedWorkerRoutingKey(request),
  );
  const subject = {
    revision,
    userId: request.localAccountId,
    storageGeneration: 0,
  };
  const { producerGeneration } = await serviceSessionDiscovery.prepare(
    { ...subject, request },
    scope,
  );
  return {
    session: makePublicService(
      prepared,
      serviceWorker.default + (mode === 'corrupt-producer' ? '?repair' : ''),
    ),
    denyOriginal: () =>
      serviceSessionDiscovery.clean(subject, scope, undefined, {
        key,
        producerGeneration,
      }),
    find: () =>
      serviceSessionDiscovery.find(request, revision).then(
        entry => entry.key,
        error => error.code,
      ),
    key,
    apiUrl: request.apiUrl,
  };
}

export async function openStandaloneSubmissions(aggregateId: string) {
  const seededAt = new Date('2026-11-02T00:00:00.000Z');
  const session = makeStandaloneAggregateSession({
    definition: standaloneDefinition,
    sharedWorkerUrl: bundledWorker.default,
    aggregateId,
    identity: { userId: 'guest' },
    backupPath: RoutePattern.parse('/' + aggregateId),
    resources: {
      counter: [
        {
          modelName: 'counter',
          id: 'cnt_host',
          version: 1,
          amount: 7,
          createdAt: seededAt,
          updatedAt: seededAt,
        },
      ],
    },
  });
  await session.initialize();
  return {
    session,
    stage: stageAggregateSessionCommand,
    waitForOutcome: (index: number) =>
      waitForReplica(
        session,
        () => session.store.getState().nodeState?.outcomeIndex === index,
      ),
  };
}

export async function openServiceCounter(
  apiUrl: string,
  userId: string,
  organizationId: string,
  offline: boolean,
  expiresAt?: number,
  clockChannel?: string,
) {
  const { revision } = await selectConnectedUser(userId);
  const session = makeConnectedServiceSession({
    definition: serviceHostDefinition,
    connectedUser: offline
      ? { userId, revision }
      : {
          userId,
          revision,
          getCredentials: () =>
            Effect.succeed({
              token: JSON.stringify({
                identity: { memberId: 'alice', organizationId },
                expiresAt,
                identityBindings: serviceHostDefinition.identityBindings,
              }),
            }),
        },
    sharedWorkerUrl:
      serviceWorker.default +
      (apiUrl.includes('plan283-production-submissions-')
        ? '?finalize&submissions'
        : '?finalize') +
      (clockChannel ? '&clock=' + clockChannel : ''),
    layer: Layer.merge(
      Layer.succeed(ZerospinApiUrl, apiUrl),
      Layer.succeed(PublishableKey, Redacted.make('pub_host')),
    ),
  });
  await session.initialize();
  return {
    session,
    stage: stageServiceSessionCommand,
    amount() {
      const { initialized } = session.store.getState();
      if (!initialized) throw new Error('Missing Service view');
      const { models } = serviceHostDefinition;
      const db = makeContractReadDb({ db: initialized.db, models });
      return session.runSync(db.findMany(models.counter))[0]?.amount;
    },
    expireWhileIdle: () => expireWhileIdle(clockChannel),
    waitForExpiry: () =>
      waitForReplica(
        session,
        () =>
          session.store.getState().nodeState?.failure?.code ===
          'session-access-expired',
      ),
    renew(deadline: number) {
      expiresAt = deadline;
    },
    waitForRetention: (pushIndex = 1) =>
      waitForReplica(
        session,
        () => session.store.getState().nodeState?.pushIndex === pushIndex,
      ),
    waitForOutcome: (index = 1) =>
      waitForReplica(
        session,
        () => session.store.getState().nodeState?.outcomeIndex === index,
      ),
    read() {
      const { nodeState } = session.store.getState();
      return {
        nodeId: nodeState?.nodeId,
        pushIndex: nodeState?.pushIndex,
        outcomeIndex: nodeState?.outcomeIndex,
      };
    },
  };
}

export async function openAggregateCounter(
  apiUrl: string,
  userId: string,
  offline: boolean,
  { submissions = false } = {},
) {
  const { revision } = await selectConnectedUser(userId);
  const aggregateId = 'red';
  const session = makeConnectedAggregateSession({
    definition: counterSession,
    aggregateId,
    connectedUser: offline
      ? { userId, revision }
      : {
          userId,
          revision,
          getCredentials: () =>
            Effect.succeed({
              token: JSON.stringify({
                aggregateId,
                identity: { memberId: userId },
                identityBindings: {},
                projection: {},
              }),
            }),
        },
    sharedWorkerUrl:
      bundledWorker.default + (submissions ? '?finalize&submissions' : ''),
    layer: Layer.merge(
      Layer.succeed(ZerospinApiUrl, apiUrl),
      Layer.succeed(PublishableKey, Redacted.make('pub_host')),
    ),
  });
  await session.initialize();
  return {
    session,
    stage: stageAggregateSessionCommand,
    waitForOutcome: (outcomeIndex: number) =>
      waitForReplica(
        session,
        () => session.store.getState().nodeState?.outcomeIndex === outcomeIndex,
      ),
    waitForRetention: (pushIndex: number) =>
      waitForReplica(
        session,
        () => session.store.getState().nodeState?.pushIndex === pushIndex,
      ),
  };
}

export async function openAggregateMatrix(url: string) {
  const { session } = await openAggregateCounter(url, 'matrix', false);
  const observation = observeHostRecovery(url);
  const channel = new BroadcastChannel(
    'zerospin-plan283:' + new URL(url).hostname,
  );
  const read = () => {
    const state = session.store.getState();
    return {
      index: state.aggregateIndex,
      status: state.nodeState?.synchronization,
      failure: state.nodeState?.failure?.code,
      amount: state.initialized?.db.values(
        sql`SELECT amount FROM counter`,
      )[0]?.[0],
    };
  };
  const seen: ReturnType<typeof read>[] = [];
  const unsubscribe = session.store.subscribe(() => seen.push(read()));
  return {
    session,
    seen,
    observed: observation,
    detach: () => session.dispose(),
    read,
    readWhen: async (ready: (snapshot: ReturnType<typeof read>) => boolean) => {
      await waitForReplica(session, () => ready(read()));
      return read();
    },
    send(step: string) {
      channel.postMessage({ type: 'matrix-frame', step });
    },
    async stage() {
      const original = stageAggregateSessionCommand({
        session,
        contractName: 'increment',
        payload: {},
      });
      if (original._tag === 'Failure') {
        throw new Error(original.failure.message);
      }
      await observation.waitFor(() =>
        observation.events.some(event => event.type === 'push'),
      );
    },
    events: observation.events,
    close: async () => {
      unsubscribe();
      observation.close();
      channel.close();
      await session.dispose();
    },
  };
}

export async function restoreServiceDiscovery(
  row: 'reference' | 'identity' | 'verified',
) {
  const prepared = await prepareServiceRecovery(
    crypto.randomUUID(),
    'preserve',
  );
  const { request, claims, sessionKey: key } = prepared;
  const { localAccountId, ...selection } = request;
  const reference = await hashNodeValue(selection);
  await discoveryTransaction(
    ['references', 'services'],
    'readwrite',
    async tx => {
      if (row === 'reference') {
        tx.objectStore('references').put(key, 'other');
      }
      tx.objectStore('services').put(
        {
          reference: row === 'reference' ? 'other' : reference,
          ...(row === 'verified' ? {} : { localAccountId }),
          claims:
            row === 'identity'
              ? {
                  ...claims,
                  identity: { ...claims.identity, organizationId: 'another' },
                }
              : claims,
        },
        key,
      );
    },
  );
  const before = await inspectServiceHost(prepared);
  const result = await connectServiceHost(prepared, serviceWorker.default).then(
    async opened => {
      try {
        const { metadata, pushIndex } = await opened.snapshot();
        return { sameProducer: metadata.nodeId === prepared.nodeId, pushIndex };
      } finally {
        await opened.close();
      }
    },
    error => ({ failure: error.code }),
  );
  return {
    ...result,
    unchanged:
      JSON.stringify(before) ===
      JSON.stringify(await inspectServiceHost(prepared)),
  };
}
