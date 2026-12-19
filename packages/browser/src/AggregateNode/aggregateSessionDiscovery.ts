import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { hashNodeValue, sessionKey } from '@zerospin/core/Node/sessionKey';
import { makeZerospinError } from '@zerospin/error';

import { assertSelectedRevision, readUserSelection } from '../connectedUser.ts';
import {
  discoveryTransaction,
  readDiscoveryValue,
} from '../Node/makeDiscoveryTransaction.ts';
import { makeAggregateNodeNamespace } from '../Node/nodeStorageNamespaces.ts';
import { recreateNodeStorage } from '../Node/recreateNodeStorage.ts';
import {
  makeSessionDiscovery,
  readGrantState,
} from '../Node/sessionDiscovery.ts';

import {
  makeAggregateSharedWorkerRoutingKey,
  type IAggregateNodeRequest,
} from './aggregateNodeRequest.ts';
import {
  clearAggregateJournals,
  grantRetirementChannel,
} from './clearAggregateJournals.ts';
import { makeAggregateNodeDefinition } from './makeAggregateNodeDefinition.ts';

const discovery = makeSessionDiscovery('aggregates');

// A grant can cover multiple definitions, claims and release versions.
function grantScope(
  request: IAggregateNodeRequest,
  aggregateId: string,
  userId: unknown,
) {
  const { apiUrl, systemName, aggregateName, lock } = request;
  if (lock.origin.kind !== 'actor') {
    throw makeZerospinError('session-actor-mismatch');
  }
  return hashNodeValue({
    apiUrl,
    systemName,
    aggregateName,
    aggregateId,
    actorName: lock.origin.actorName,
    userId,
  });
}

/** Discard only the old Actor's Node databases, including its local development histories. */
async function removeStorage(key: string) {
  const namespace = makeAggregateNodeNamespace(key);
  await navigator.locks.request(namespace + ':lifetime', async () => {
    for (const { name } of await indexedDB.databases()) {
      if (name === namespace || name?.startsWith(namespace + '/history/')) {
        await recreateNodeStorage(name, () => {});
      }
    }
  });
}

interface IGrantSubject {
  request: IAggregateNodeRequest;
  aggregateId: string;
  userId: string;
  revision: number;
}

export const aggregateSessionDiscovery = {
  check: discovery.check,
  resolveDatabase: discovery.resolveDatabase,
  /** Fence ticket and credential responses against newer decisions from another tab. */
  async grantVersion({ request, aggregateId, userId }: IGrantSubject) {
    const scope = await grantScope(request, aggregateId, userId);
    return discoveryTransaction(
      ['user'],
      'readonly',
      async tx => (await readGrantState(tx, scope)).version,
    );
  },
  async observeGrant(
    props: IGrantSubject &
      (
        | {
            expectedVersion: number;
            grant?: {
              grantId: string;
              key: string;
              claims: Readonly<Record<string, unknown>>;
            };
          }
        | { revokedGrantId: string }
      ),
  ) {
    const { request, aggregateId, userId, revision, ...decision } = props;
    const grant = 'grant' in decision ? decision.grant : undefined;
    const grantId = grant?.grantId;
    const revokedGrantId =
      'revokedGrantId' in decision ? decision.revokedGrantId : undefined;
    const scope = await grantScope(request, aggregateId, userId);
    const reference =
      grant &&
      (await makeAggregateSharedWorkerRoutingKey(request, aggregateId));
    const affected = await discoveryTransaction(
      ['user', 'aggregates', 'references'],
      'readwrite',
      async tx => {
        const selected = await readUserSelection(tx);
        assertSelectedRevision(selected, revision);
        if (selected.userId !== userId) {
          throw makeZerospinError('node-authentication-identity-mismatch');
        }
        const current = await readGrantState(tx, scope);
        if (
          'expectedVersion' in decision &&
          current.version !== decision.expectedVersion &&
          grantId !== current.grantId
        ) {
          if (grantId === undefined) return [];
          throw makeZerospinError('session-grant-changed');
        }
        if (
          revokedGrantId === undefined
            ? grantId !== current.grantId || grantId === undefined
            : current.grantId === revokedGrantId
        ) {
          tx.objectStore('user').put(
            {
              version: current.version + 1,
              ...(grantId === undefined ? {} : { grantId }),
            },
            scope,
          );
        }
        const store = tx.objectStore('aggregates');
        const references = tx.objectStore('references');
        const tombstone = (id: string) => ({
          retired: true,
          cleanupPending: true,
          grantScope: scope,
          grantId: id,
        });
        // Index the Node before any snapshot can reach disk. Only remember publishes offline access.
        if (
          grant &&
          (await readDiscoveryValue(store, grant.key)) === undefined
        ) {
          store.put(
            { reference, claims: grant.claims, grantScope: scope, grantId },
            grant.key,
          );
        }
        const retire: string[] = [];
        await new Promise<void>((resolve, reject) => {
          const cursor = store.openCursor();
          cursor.onerror = () => reject(cursor.error);
          cursor.onsuccess = () => {
            const row = cursor.result;
            if (!row) return resolve();
            const entry = row.value;
            if (
              entry.grantScope === scope &&
              entry.retired &&
              grantId !== undefined &&
              entry.grantId === grantId
            ) {
              reject(makeZerospinError('session-access-revoked'));
              return;
            }
            if (
              entry.grantScope === scope &&
              (revokedGrantId === undefined
                ? entry.grantId !== grantId
                : entry.grantId === revokedGrantId) &&
              typeof row.primaryKey === 'string'
            ) {
              const key = row.primaryKey;
              if (entry.retired) {
                if (entry.cleanupPending) retire.push(key);
                row.continue();
                return;
              }
              retire.push(key);
              const lookup = references.get(entry.reference);
              lookup.onsuccess = () => {
                if (lookup.result === key) references.delete(entry.reference);
              };
              // A previously issued ticket racing removal cannot restore this cached identity.
              row.update(tombstone(entry.grantId));
            }
            row.continue();
          };
        });
        return retire;
      },
    );
    if (affected.length === 0) return;
    const channel = new BroadcastChannel(grantRetirementChannel);
    channel.postMessage(affected);
    channel.close();
    clearAggregateJournals(affected);
    await Promise.all(affected.map(removeStorage));
    // A crash or blocked deletion leaves the tombstone pending for the next observation.
    await discoveryTransaction(['aggregates'], 'readwrite', async tx => {
      const store = tx.objectStore('aggregates');
      for (const key of affected) {
        const lookup = store.get(key);
        lookup.onsuccess = () => {
          const entry = lookup.result;
          if (entry?.retired && entry.cleanupPending) {
            store.put({ ...entry, cleanupPending: false }, key);
          }
        };
      }
    });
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
    proof?: IDevelopmentHistory,
    grantId?: string,
  ) {
    const definition = await makeAggregateNodeDefinition(
      request,
      claims,
      aggregateId,
      grantId,
    );
    await discovery.remember(
      await makeAggregateSharedWorkerRoutingKey(request, aggregateId),
      await sessionKey(definition.identity),
      claims,
      revision,
      proof,
      grantId === undefined
        ? undefined
        : {
            grantId,
            grantScope: await grantScope(request, aggregateId, claims.userId),
          },
    );
  },
};
