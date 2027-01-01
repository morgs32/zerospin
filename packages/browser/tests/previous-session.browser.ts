import { selectConnectedUser } from '@zerospin/browser/connectedUser';
import { closeNodeStorageOwner } from '@zerospin/browser/Node/closeNodeStorageOwner';
import {
  discoveryTransaction,
  readDiscoveryValue,
} from '@zerospin/browser/Node/makeDiscoveryTransaction';
import { makeNodeNamespaceLease } from '@zerospin/browser/Node/makeNodeNamespaceLease';
import {
  makeAggregateNodeNamespace,
  makeServiceNodeNamespace,
} from '@zerospin/browser/Node/nodeStorageNamespaces';
import { openWaSqliteNodeStorage } from '@zerospin/browser/Node/openWaSqliteNodeStorage';
import { aggregateNodeDatabase } from '@zerospin/core/AggregateNode/aggregateNodeDatabase';
import { aggregateNodeTables } from '@zerospin/core/AggregateNode/aggregateNodeTables';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeNodeSqlGate } from '@zerospin/core/Node/makeNodeSqlGate';
import { hashNodeValue } from '@zerospin/core/Node/sessionKey';
import { serviceNodeTables } from '@zerospin/core/ServiceNode/serviceNodeTables';
import { sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { legacyServiceNodeDatabase } from '../../core/tests/fixtures/recovery/legacyServiceNodeDatabase.ts';

import { definition, sqliteWasmUrl } from './aggregate-host.browser.ts';

// The old login and producer predate the identity shape and owner fields on
// Session locks. Use their actual wire fields, independent of today's builders.
const counter = {
  sessionName: 'counter',
  models: { counter: { modelName: 'counter', version: 1 } },
  contracts: {
    increment: { commandName: 'increment', version: 1 },
    createCounter: { commandName: 'createCounter', version: 1 },
  },
};
const actor = { actorName: 'member', actorVersion: 1 };
const metadata = {
  nodeId: 'node_prior',
  admittedThroughPushIndex: 0,
  dispositionChainHash: '0'.repeat(64),
  pushPaused: true,
};
const original = {
  nodeIndex: 1,
  sessionId: 'sesn_prior',
  sessionIndex: 1,
  pushIndex: 1,
  commandName: 'increment',
  payload: '{}',
  stagingOutcome: { result: 1, completedAt: '2026-10-27T01:00:00.000Z' },
} as const;

async function previousProducer(props: {
  store: 'aggregates' | 'services';
  userId: string;
  namespace: string;
  journalKey: string;
  key: string;
  entry: {
    reference: string;
    claims: unknown;
    localAccountId?: string;
    storageGeneration?: number;
  };
  database: typeof legacyServiceNodeDatabase;
  seed(db: SqliteRemoteDatabase): Promise<void>;
}) {
  const { store, userId, namespace, key, entry, database, seed } = props;
  await selectConnectedUser(userId);
  async function read(create = false) {
    const lease = makeNodeNamespaceLease(namespace);
    await lease.ready;
    let storage:
      | Awaited<ReturnType<typeof openWaSqliteNodeStorage>>
      | undefined;
    try {
      storage = await openWaSqliteNodeStorage({
        namespace,
        sqliteWasmUrl,
        create,
      });
      const { db } = storage;
      if (create) {
        await database.initializeSchema(db, {
          create,
          transaction: makeNodeSqlGate(db, () => {}).transaction,
          verifyBinding: async () => {
            throw new Error('Previous producer fixture requires fresh storage');
          },
          initializeProducer: () => seed(db),
        });
      }
      return {
        metadata: await db.values(sql`SELECT * FROM nodeMetadata`),
        commands: await db.values(
          sql`SELECT * FROM commands ORDER BY nodeIndex`,
        ),
        ledger: await db.values(sql`SELECT * FROM applied_migrations`),
      };
    } finally {
      await closeNodeStorageOwner({
        namespace: lease,
        ...(storage && { storage }),
      });
    }
  }
  await read(true);
  const journal = props.journalKey + ':' + metadata.nodeId + ':sesn_prior:1';
  localStorage.setItem(journal, 'pending');
  await discoveryTransaction(['references', store], 'readwrite', async tx => {
    tx.objectStore('references').put(key, entry.reference);
    tx.objectStore(store).put(entry, key);
  });
  return {
    async inspect() {
      return {
        ...(await read()),
        journal: localStorage.getItem(journal),
        owner: await discoveryTransaction([store], 'readonly', tx =>
          readDiscoveryValue(tx.objectStore(store), key),
        ),
      };
    },
    reference: () =>
      discoveryTransaction(['references'], 'readonly', tx =>
        readDiscoveryValue(tx.objectStore('references'), entry.reference),
      ),
    key,
  };
}

export async function previousService(apiUrl: string, userId: string) {
  const address = {
    apiUrl,
    publishableKey: 'pub_host',
    systemName: 'plan234Host',
    serviceName: 'counter',
    serviceVersion: 1,
    sessionName: 'counter',
  };
  const lock = { ...counter, ...actor };
  const claims = {
    userId,
    memberId: userId,
    authorization: { role: 'member' },
  };
  const key = await hashNodeValue({
    ...address,
    ...actor,
    claims,
    definitionHash: await hashNodeValue(lock),
  });
  return previousProducer({
    store: 'services',
    userId,
    key,
    namespace: makeServiceNodeNamespace(key),
    journalKey: 'service:' + key,
    entry: { reference: await hashNodeValue({ ...address, lock }), claims },
    database: legacyServiceNodeDatabase,
    async seed(db) {
      await db
        .insert(serviceNodeTables.metadata)
        .values({ ...metadata, sessionKey: key, serviceIndex: 0 });
      await db.insert(serviceNodeTables.commands).values(original);
    },
  });
}

async function previousCounterKeys(
  apiUrl: string,
  userId: string,
  declared = false,
) {
  const aggregateId = 'red';
  const address = {
    apiUrl,
    publishableKey: 'pub_host',
    systemName: 'hostVerification',
    aggregateName: 'account',
    aggregateVersion: 1,
    sessionName: 'counter',
  };
  // A lock can declare identity before the browser binds this producer to an account.
  const lock = declared
    ? makeAggregateSessionLock(definition)
    : {
        ...counter,
        origin: { kind: 'actor', ...actor },
        contracts: {
          ...counter.contracts,
          createCounters: { commandName: 'createCounters', version: 1 },
        },
      };
  const claims = { aggregateId, userId, memberId: userId };
  const key = await hashNodeValue({
    ...address,
    aggregateId,
    ...actor,
    claims,
    definitionHash: await hashNodeValue(lock),
  });
  const reference = await hashNodeValue({
    request: { ...address, lock },
    aggregateId,
  });
  return { key, reference, aggregateId, claims };
}

export async function previousCounterCleanup(apiUrl: string, userId: string) {
  const { key, reference } = await previousCounterKeys(apiUrl, userId);
  const scope = 'zerospin:aggregate-storage:' + reference + ':' + userId;
  // Unlink committed before deletion. The old cleanup did not carry a storage generation.
  await selectConnectedUser(userId);
  await discoveryTransaction(['user'], 'readwrite', async tx => {
    tx.objectStore('user').put(
      {
        generation: 1,
        producerGeneration: 0,
        pending: { keys: [key], applicationFiles: true },
      },
      scope,
    );
  });
  return () =>
    discoveryTransaction(['user'], 'readonly', tx =>
      readDiscoveryValue(tx.objectStore('user'), scope),
    );
}

export async function previousCounter(
  apiUrl: string,
  userId: string,
  declared = false,
) {
  const { key, reference, aggregateId, claims } = await previousCounterKeys(
    apiUrl,
    userId,
    declared,
  );
  return previousProducer({
    store: 'aggregates',
    userId,
    key,
    namespace: makeAggregateNodeNamespace(key),
    journalKey: 'aggregate:' + key + '.0',
    entry: { reference, claims, storageGeneration: 0 },
    database: aggregateNodeDatabase,
    async seed(db) {
      await db.insert(aggregateNodeTables.metadata).values({
        ...metadata,
        sessionKey: key,
        aggregateId,
        aggregateIndex: 0,
      });
      await db
        .insert(aggregateNodeTables.commands)
        .values({ ...original, claims });
    },
  });
}

export async function previousTeam(apiUrl: string) {
  const userId = 'user_alice';
  const aggregateId = 'red';
  const address = {
    apiUrl,
    publishableKey: 'pub_host',
    systemName: 'team-chatroom',
    aggregateName: 'team',
    aggregateVersion: 2,
    sessionName: 'memberTeam',
  };
  const member = { actorName: 'member', actorVersion: 2 };
  const lock = {
    sessionName: 'memberTeam',
    origin: { kind: 'actor', ...member },
    models: {
      membership: { modelName: 'membership', version: 1 },
      message: { modelName: 'message', version: 1 },
      messageAttachment: { modelName: 'messageAttachment', version: 1 },
    },
    contracts: {
      sendMessage: {
        commandName: 'sendMessage',
        version: 2,
        protectedKeys: ['senderUserId'],
      },
    },
  };
  const identityBindings = {
    sendMessage: {
      contractVersion: 2,
      identityBindings: { senderUserId: 'userId' },
    },
  };
  const identity = { userId };
  const claims = {
    aggregateId,
    identity,
    identityBindings,
    projection: {},
    claims: {},
  };
  const key = await hashNodeValue({
    ...address,
    aggregateId,
    ...member,
    claims: { aggregateId, identity },
    definitionHash: await hashNodeValue({
      lock,
      localAccountId: userId,
      identityBindings,
    }),
  });
  const reference = await hashNodeValue({
    request: { ...address, lock, localAccountId: userId },
    aggregateId,
  });
  return previousProducer({
    store: 'aggregates',
    userId,
    key,
    namespace: makeAggregateNodeNamespace(key),
    journalKey: 'aggregate:' + key + '.0',
    entry: { reference, claims, localAccountId: userId, storageGeneration: 0 },
    database: aggregateNodeDatabase,
    async seed(db) {
      await db.insert(aggregateNodeTables.metadata).values({
        ...metadata,
        sessionKey: key,
        aggregateId,
        aggregateIndex: 0,
      });
      await db.insert(aggregateNodeTables.commands).values({
        ...original,
        claims,
        commandName: 'sendMessage',
        payload: JSON.stringify({
          messageId: 'msg_earlier',
          senderUserId: userId,
          body: 'Pending',
          attachments: [],
        }),
        stagingOutcome: { ...original.stagingOutcome, result: null },
      });
    },
  });
}
