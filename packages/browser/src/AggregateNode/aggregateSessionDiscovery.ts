import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { omit } from 'es-toolkit';

import { assertSelectedRevision, readUserSelection } from '../connectedUser.ts';
import {
  discoveryTransaction,
  readDiscoveryValue,
} from '../Node/makeDiscoveryTransaction.ts';
import { makeNodeNamespaceLease } from '../Node/makeNodeNamespaceLease.ts';
import { makeAggregateNodeNamespace } from '../Node/nodeStorageNamespaces.ts';
import { recreateNodeStorage } from '../Node/recreateNodeStorage.ts';
import { makeSessionDiscovery } from '../Node/sessionDiscovery.ts';

import {
  makeAggregateSharedWorkerRoutingKey,
  type IAggregateNodeRequest,
} from './aggregateNodeRequest.ts';
import {
  AggregateStorageKey,
  clearRetiredAggregateJournals,
  retiredJournalKey,
  retirementChannel,
} from './clearAggregateJournals.ts';
import { makeAggregateNodeDefinition } from './makeAggregateNodeDefinition.ts';

const discovery = makeSessionDiscovery('aggregates');
// Cleanup needs ownership even if the stored development history cannot be read.
const DiscoveryOwner = Schema.Struct({
  localAccountId: Schema.NonEmptyString,
  reference: Schema.String,
});
const Storage = Schema.Struct({
  generation: Schema.Int,
  producerGeneration: Schema.Int,
  pending: Schema.optionalKey(
    Schema.Struct({
      keys: Schema.Array(AggregateStorageKey),
      applicationFiles: Schema.Boolean,
    }),
  ),
});

export interface IAggregateStorageScope {
  apiUrl: string;
  systemName: string;
  aggregateName: string;
  aggregateVersion: number;
  aggregateId: string;
  actorName: string;
  actorVersion: number;
  sessionName: string;
  userId: string;
  storageGeneration: number;
}
export type IAggregateAccessCleanup = (
  scope: IAggregateStorageScope,
) => Promise<void>;

// Once the attachment joins shared recovery or synchronization, only that
// operation may retire storage for its Actor decision.
export interface IAggregateOpening {
  scope: string;
  producerGeneration: number | undefined;
}

interface ISubject {
  request: IAggregateNodeRequest;
  aggregateId: string;
  revision: number;
  userId: string;
  storageGeneration: number;
}

// The routing key includes the endpoint, System, release, Actor, lock, session and Aggregate ID.
// This local counter fences old browser work. It says nothing about current access.
export function aggregateStorageLock(reference: string, userId: string) {
  return `zerospin:aggregate-storage:${reference}:${userId}`;
}

async function readStorage(
  tx: IDBTransaction,
  scope: string,
): Promise<typeof Storage.Type> {
  const value = await readDiscoveryValue(tx.objectStore('user'), scope);
  return value === undefined
    ? { generation: 0, producerGeneration: 0 }
    : Effect.runSync(
        Schema.decodeUnknownEffect(Storage)(value).pipe(
          mapParseError({
            code: 'node-discovery-incomplete',
            prefix: 'Invalid Aggregate storage state',
          }),
        ),
      );
}

async function assertStorage(
  tx: IDBTransaction,
  scope: string,
  generation: number,
  publishingKey?: string,
) {
  const current = await readStorage(tx, scope);
  if (current.generation !== generation || current.pending) {
    // The unlink commit can beat the retirement broadcast to a tab installing
    // a view. Only the matching durable marker proves denial for this binding.
    if (publishingKey !== undefined) {
      const retired = await readDiscoveryValue(
        tx.objectStore('user'),
        retiredJournalKey(publishingKey),
      );
      if (typeof retired === 'number' && generation <= retired) {
        throw makeZerospinError('session-access-revoked');
      }
    }
    throw makeZerospinError('node-authentication-cancelled');
  }
  return current;
}

async function unlinkAggregateNodes(
  tx: IDBTransaction,
  reference: string,
  userId: string,
  generation: number,
) {
  const references = tx.objectStore('references');
  const store = tx.objectStore('aggregates');
  const keys: string[] = [];
  await new Promise<void>((resolve, reject) => {
    const cursor = store.openCursor();
    cursor.onerror = () => reject(cursor.error);
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return resolve();
      const decoded = Schema.decodeUnknownOption(DiscoveryOwner)(row.value);
      if (
        decoded._tag === 'Some' &&
        decoded.value.reference === reference &&
        decoded.value.localAccountId === userId
      ) {
        if (!Schema.is(AggregateStorageKey)(row.primaryKey)) {
          reject(makeZerospinError('node-discovery-incomplete'));
          return;
        }
        keys.push(row.primaryKey);
        tx.objectStore('user').put(
          generation,
          retiredJournalKey(row.primaryKey),
        );
        row.delete();
      }
      row.continue();
    };
  });
  const published = await readDiscoveryValue(references, reference);
  if (typeof published === 'string' && keys.includes(published)) {
    references.delete(reference);
  }
  return keys;
}

/*
 * Mark denial before draining handles. A crash leaves the exact cleanup pending.
 * 1. Unlink offline discovery and advance the local generation together.
 * 2. Evict the old attachments, including other SharedWorker builds.
 * 3. Delete the databases and application files before allowing a new open.
 */
async function cleanStorage(
  subject: ISubject,
  reference: string,
  cleanup: IAggregateAccessCleanup | undefined,
  checkedProducerGeneration?: number,
  isCurrent?: () => boolean,
) {
  const { request, aggregateId, revision, userId, storageGeneration } = subject;
  const {
    apiUrl,
    systemName,
    aggregateName,
    aggregateVersion,
    sessionName,
    lock,
  } = request;
  const { origin } = lock;
  if (origin.kind !== 'actor') {
    throw makeZerospinError('session-actor-mismatch');
  }
  const scope = aggregateStorageLock(reference, userId);
  await navigator.locks.request(scope, async () => {
    // 1 — Only the checked user and storage generation can lose offline access.
    const state = await discoveryTransaction(
      ['user', 'aggregates', 'references'],
      'readwrite',
      async tx => {
        if (isCurrent && !isCurrent()) return;
        const selected = await readUserSelection(tx);
        assertSelectedRevision(selected, revision);
        if (selected.userId !== userId) {
          throw makeZerospinError('node-authentication-identity-mismatch');
        }
        const current = await readStorage(tx, scope);
        if (current.generation !== storageGeneration) {
          if (checkedProducerGeneration !== undefined) return;
          throw makeZerospinError('node-authentication-cancelled');
        }
        if (checkedProducerGeneration === undefined) return current;
        // Producer replacement also writes 'user'. This transaction holds the
        // checked generation through the cursor scan and the unlink commit.
        if (current.producerGeneration !== checkedProducerGeneration) return;
        if (current.pending) return current;
        const keys = await unlinkAggregateNodes(
          tx,
          reference,
          userId,
          storageGeneration,
        );
        // Roll back the cursor writes if the requesting attachment was cancelled.
        if (isCurrent && !isCurrent()) {
          throw makeZerospinError('node-authentication-cancelled');
        }
        const next = {
          generation: storageGeneration + 1,
          producerGeneration: 0,
          pending: { keys, applicationFiles: cleanup !== undefined },
        };
        tx.objectStore('user').put(next, scope);
        return next;
      },
    );
    if (!state?.pending) return;
    const { keys, applicationFiles } = state.pending;
    const generation = state.generation - 1;

    // 2 — Each tab can clear only the retired generation of its Window journal.
    const channel = new BroadcastChannel(retirementChannel);
    channel.postMessage({ keys, generation });
    channel.close();

    // 3 — Wait for SQLite handles to close. The scope lock also excludes application writes.
    const namespaces = keys.map(makeAggregateNodeNamespace);
    const leases = namespaces.map(makeNodeNamespaceLease);
    try {
      await Promise.all(leases.map(lease => lease.ready));
      for (const { name } of await indexedDB.databases()) {
        if (
          name &&
          namespaces.some(
            namespace =>
              name === namespace || name.startsWith(namespace + '/history/'),
          )
        ) {
          await recreateNodeStorage(name, () => {});
        }
      }
      if (applicationFiles && !cleanup) {
        throw makeZerospinError({
          code: 'node-discovery-incomplete',
          message:
            'Cannot finish Aggregate cleanup without onAggregateAccessDenied',
        });
      }
      if (applicationFiles) {
        await cleanup?.({
          apiUrl,
          systemName,
          aggregateName,
          aggregateVersion,
          aggregateId,
          sessionName,
          actorName: origin.actorName,
          actorVersion: origin.actorVersion,
          userId,
          storageGeneration: generation,
        });
      }
    } finally {
      await Promise.all(leases.map(lease => lease.close()));
    }
    await discoveryTransaction(['user'], 'readwrite', async tx => {
      tx.objectStore('user').put(
        {
          generation: state.generation,
          producerGeneration: state.producerGeneration,
        },
        scope,
      );
    });
  });
}

export const aggregateSessionDiscovery = {
  check: discovery.check,
  // Publish synchronously under the same transaction that checks retirement.
  // A notice may have arrived before the first view finished hashing its identity.
  publish(
    scope: string,
    revision: number,
    generation: number,
    key: string,
    deliver: () => void,
  ) {
    return discoveryTransaction(['user'], 'readonly', async tx => {
      assertSelectedRevision(await readUserSelection(tx), revision);
      await assertStorage(tx, scope, generation, key);
      deliver();
    });
  },
  resolveDatabase: discovery.resolveDatabase,
  generation(reference: string, userId: string) {
    return discoveryTransaction(['user'], 'readonly', async tx => {
      const [state] = await Promise.all([
        readStorage(tx, aggregateStorageLock(reference, userId)),
        clearRetiredAggregateJournals(tx),
      ]);
      return state.generation;
    });
  },
  producerGeneration(scope: string) {
    return discoveryTransaction(
      ['user'],
      'readonly',
      async tx => (await readStorage(tx, scope)).producerGeneration,
    );
  },
  advanceProducer(props: {
    scope: string;
    revision: number;
    storageGeneration: number;
  }) {
    const { scope, revision, storageGeneration } = props;
    return discoveryTransaction(['user'], 'readwrite', async tx => {
      assertSelectedRevision(await readUserSelection(tx), revision);
      const current = await assertStorage(tx, scope, storageGeneration);
      tx.objectStore('user').put(
        {
          generation: storageGeneration,
          producerGeneration: current.producerGeneration + 1,
        },
        scope,
      );
    });
  },
  async prepare(
    subject: ISubject,
    reference: string,
    cleanup?: IAggregateAccessCleanup,
  ): Promise<IAggregateOpening> {
    const scope = aggregateStorageLock(reference, subject.userId);
    // A current login may still point to a producer from before unprotected
    // Sessions recorded a verified identity. Never infer its author or replace it.
    const unboundReference =
      Object.keys(subject.request.lock.identityBindings).length === 0
        ? await makeAggregateSharedWorkerRoutingKey(
            omit(subject.request, ['localAccountId']),
            subject.aggregateId,
          )
        : undefined;
    const state = await discoveryTransaction(
      ['user', 'references'],
      'readonly',
      async tx => {
        assertSelectedRevision(await readUserSelection(tx), subject.revision);
        if (
          unboundReference &&
          (await readDiscoveryValue(
            tx.objectStore('references'),
            unboundReference,
          )) !== undefined
        ) {
          throw makeZerospinError({
            code: 'node-storage-upgrade-identity-required',
            message:
              'An earlier Aggregate producer lacks a verified identity. Use its previous runtime to submit pending work before switching accounts.',
          });
        }
        return readStorage(tx, scope);
      },
    );
    if (state.generation !== subject.storageGeneration) {
      throw makeZerospinError('node-authentication-cancelled');
    }
    if (state.pending) await cleanStorage(subject, reference, cleanup);
    return { scope, producerGeneration: state.producerGeneration };
  },
  deny(
    subject: ISubject,
    reference: string,
    checkedProducerGeneration: number,
    cleanup?: IAggregateAccessCleanup,
    isCurrent?: () => boolean,
  ) {
    return cleanStorage(
      subject,
      reference,
      cleanup,
      checkedProducerGeneration,
      isCurrent,
    );
  },
  // A tab can disappear between installing the snapshot and publishing offline discovery.
  reserve(
    subject: ISubject,
    reference: string,
    key: string,
    claims: Readonly<Record<string, unknown>>,
  ) {
    return discoveryTransaction(
      ['user', 'aggregates'],
      'readwrite',
      async tx => {
        const selected = await readUserSelection(tx);
        assertSelectedRevision(selected, subject.revision);
        if (
          selected.userId !== subject.userId ||
          subject.request.localAccountId !== subject.userId
        ) {
          throw makeZerospinError('node-authentication-identity-mismatch');
        }
        await assertStorage(
          tx,
          aggregateStorageLock(reference, subject.userId),
          subject.storageGeneration,
        );
        const store = tx.objectStore('aggregates');
        if ((await readDiscoveryValue(store, key)) === undefined) {
          store.put(
            {
              reference,
              claims,
              storageGeneration: subject.storageGeneration,
              localAccountId: subject.userId,
            },
            key,
          );
        }
      },
    );
  },
  async find(
    request: IAggregateNodeRequest,
    aggregateId: string,
    revision: number,
  ) {
    return discovery.find(
      await makeAggregateSharedWorkerRoutingKey(request, aggregateId),
      revision,
    );
  },
  async remember(
    request: IAggregateNodeRequest,
    claims: Readonly<Record<string, unknown>>,
    aggregateId: string,
    revision: number,
    storageGeneration: number,
    proof?: IDevelopmentHistory,
  ) {
    const definition = await makeAggregateNodeDefinition(
      request,
      claims,
      aggregateId,
    );
    const reference = await makeAggregateSharedWorkerRoutingKey(
      request,
      aggregateId,
    );
    const userId = request.localAccountId;
    if (typeof userId !== 'string') {
      throw makeZerospinError('node-authentication-identity-mismatch');
    }
    const scope = aggregateStorageLock(reference, userId);
    await discovery.remember(
      reference,
      await sessionKey(definition.identity),
      claims,
      userId,
      revision,
      proof,
      async tx =>
        (await assertStorage(tx, scope, storageGeneration)).generation,
    );
  },
};
