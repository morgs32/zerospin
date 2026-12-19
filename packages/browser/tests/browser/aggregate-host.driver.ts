import { aggregateSessionDiscovery } from '@zerospin/browser/AggregateNode/aggregateSessionDiscovery';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { makeAggregateNodeNamespace } from '@zerospin/browser/Node/nodeStorageNamespaces';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import {
  connect,
  inspect,
  observeHostRecovery,
  prepare,
} from '../aggregate-host.browser';
import * as bundledWorker from '../aggregate-host.worker?sharedworker&url';
import { makePublicAggregate } from '../aggregate-public.browser';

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

export async function replaceGrant(development: boolean) {
  const runId = crypto.randomUUID();
  const prepared = await prepare(
    runId,
    development
      ? `https://zerospin.qrk.localhost/__zerospin-test__/plan283-dev-reset-grant-${runId}`
      : 'https://plan283-production-grant-' + runId + '.invalid',
    'monday',
  );
  const { request, claims, aggregateId, revision, key: oldKey } = prepared;
  const other = aggregateId + '-other';
  const otherClaims = { ...claims, aggregateId: other };
  const otherKey = await sessionKey(
    (await makeAggregateNodeDefinition(request, otherClaims, other, 'monday'))
      .identity,
  );
  await aggregateSessionDiscovery.remember(
    request,
    otherClaims,
    other,
    revision,
    undefined,
    'monday',
  );
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(makeAggregateNodeNamespace(otherKey));
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      open.result.close();
      resolve();
    };
  });
  const journal = (key: string) => 'aggregate:' + key + ':node:session:1';
  for (const key of [oldKey, otherKey]) {
    localStorage.setItem(journal(key), 'pending');
  }
  const exists = async (key: string) =>
    (await indexedDB.databases()).some(
      db => db.name === makeAggregateNodeNamespace(key),
    );
  const offline = await connect(prepared, bundledWorker.default);
  await offline.retain(1);
  await aggregateSessionDiscovery.observeGrant({
    expectedVersion: await aggregateSessionDiscovery.grantVersion({
      request,
      aggregateId,
      userId: claims.userId,
      revision,
    }),
    request,
    aggregateId,
    userId: claims.userId,
    revision,
    grant: { grantId: 'monday', key: oldKey, claims },
  });
  const continued = await exists(oldKey);
  const observer = observeHostRecovery(request.apiUrl);
  const fresh = makePublicAggregate(prepared, bundledWorker.default);
  try {
    await fresh.initialize();
    const state = fresh.store.getState();
    if (state.status !== 'ready') {
      throw new Error(
        'grant replacement failed ' + JSON.stringify(state.failure),
      );
    }
    await observer.waitFor(() =>
      observer.events.some(e => e.type === 'resume'),
    );
    const staleAccess = await aggregateSessionDiscovery
      .check(oldKey, revision, true)
      .catch(error => error.code);
    const resumed = state.initialized?.grantId;
    return {
      continued,
      interrupted: await exists(oldKey),
      otherMailbox: await exists(otherKey),
      resumed,
      freshSnapshot: observer.events.some(
        e =>
          e.type === 'snapshot' &&
          !!e.nodeId &&
          e.nodeId ===
            observer.events.find(event => event.type === 'resume')?.nodeId,
      ),
      freshNode: observer.events.some(
        e => e.type === 'resume' && !!e.nodeId && e.nodeId !== prepared.nodeId,
      ),
      oldPush: observer.events.some(e => e.type === 'push'),
      oldJournal: localStorage.getItem(journal(oldKey)),
      otherJournal: localStorage.getItem(journal(otherKey)),
      staleAccess,
    };
  } finally {
    observer.close();
    await fresh.dispose();
    await offline.close().catch(() => undefined);
  }
}

export async function deniedAccess(
  phase: 'credentials' | 'socket' | 'replay' | 'interrupted' | 'recovery',
) {
  const runId = crypto.randomUUID();
  const prepared = await prepare(
    runId,
    `https://plan283-production-grant-${phase}-${runId}.invalid`,
    phase === 'replay' || phase === 'interrupted' ? 'monday' : 'thursday',
  );
  const { request, aggregateId, revision, claims } = prepared;
  const definition = await makeAggregateNodeDefinition(
    request,
    claims,
    aggregateId,
    'thursday',
  );
  const namespace = makeAggregateNodeNamespace(
    await sessionKey(definition.identity),
  );
  const retained = async () =>
    (await indexedDB.databases()).some(db => db.name === namespace);
  const offline = () =>
    aggregateSessionDiscovery
      .find(request, aggregateId, revision)
      .catch(error => error.code);
  if (phase === 'interrupted') {
    const observer = observeHostRecovery(request.apiUrl);
    const first = makePublicAggregate(prepared, bundledWorker.default);
    const opening = first.initialize().catch(() => undefined);
    try {
      await observer.waitFor(() =>
        observer.events.some(event => event.type === 'resume'),
      );
    } finally {
      observer.close();
      await first.dispose();
      await opening;
    }
    if (
      !(await retained()) ||
      (await offline()) !== 'node-offline-identity-missing'
    ) {
      throw new Error('Expected an installed snapshot without offline access');
    }
  }
  const denied = makePublicAggregate(
    prepared,
    bundledWorker.default,
    phase === 'credentials' || phase === 'interrupted'
      ? () => Effect.fail(makeZerospinError('session-access-revoked'))
      : undefined,
  );
  const observer = observeHostRecovery(request.apiUrl);
  try {
    await denied.initialize().catch(() => undefined);
    if (phase === 'recovery') {
      // A retry encounters a checkpoint conflict. The grant changes during repair.
      if (denied.store.getState().status !== 'ready') {
        throw new Error('Expected a live grant');
      }
      const channel = new BroadcastChannel(
        'zerospin-plan283:' + new URL(request.apiUrl).hostname,
      );
      channel.postMessage({ type: 'drop-socket', worker: false });
      channel.close();
      await observer.waitFor(() =>
        observer.events.some(event => event.type === 'access-unavailable'),
      );
      if (!(await retained()) || (await offline()).grantId !== 'thursday') {
        throw new Error('A temporary outage retired the existing grant');
      }
      await observer.waitFor(() => observer.events.at(-1)?.type === 'ticket');
      const deadline = performance.now() + 3000;
      while ((await retained()) && performance.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    return {
      failure: denied.store.getState().failure?.code,
      offline: await offline(),
      retained: await retained(),
    };
  } finally {
    observer.close();
    await denied.dispose();
  }
}

export async function lateGrantResponses() {
  const prepared = await prepare(crypto.randomUUID(), undefined, 'monday');
  const { request, aggregateId, claims, revision } = prepared;
  const context = { request, aggregateId, userId: claims.userId, revision };
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const denied = makePublicAggregate(prepared, bundledWorker.default, () =>
    Effect.gen(function* () {
      entered.resolve();
      yield* Effect.promise(() => release.promise);
      return yield* makeZerospinError('session-access-revoked');
    }),
  );
  try {
    const opening = denied.initialize().catch(() => undefined);
    await entered.promise;
    const expectedVersion =
      await aggregateSessionDiscovery.grantVersion(context);
    const { identity } = await makeAggregateNodeDefinition(
      request,
      claims,
      aggregateId,
      'thursday',
    );
    const replacement = {
      ...context,
      expectedVersion,
      grant: { grantId: 'thursday', key: await sessionKey(identity), claims },
    };
    // Fail after retirement commits, before any old database can be deleted.
    const databases = indexedDB.databases;
    let interrupted = false;
    try {
      indexedDB.databases = async () => {
        throw new Error('storage suspended');
      };
      await aggregateSessionDiscovery.observeGrant(replacement);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'storage suspended') {
        throw error;
      }
      interrupted = true;
    } finally {
      indexedDB.databases = databases;
    }
    await aggregateSessionDiscovery.observeGrant(replacement);
    const retainedOldStorage = (await indexedDB.databases()).some(
      db => db.name === prepared.namespace,
    );
    await aggregateSessionDiscovery.remember(
      request,
      claims,
      aggregateId,
      revision,
      undefined,
      'thursday',
    );
    release.resolve();
    await opening;
    await aggregateSessionDiscovery.observeGrant({
      ...context,
      revokedGrantId: 'monday',
    });
    const stale = await aggregateSessionDiscovery
      .observeGrant({
        ...context,
        expectedVersion,
        grant: { grantId: 'monday', key: prepared.key, claims },
      })
      .catch(error => error.code);
    return {
      stale,
      interrupted,
      retainedOldStorage,
      retained: (
        await aggregateSessionDiscovery.find(request, aggregateId, revision)
      ).grantId,
    };
  } finally {
    release.resolve();
    await denied.dispose();
  }
}
