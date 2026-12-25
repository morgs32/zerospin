import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { assertSelectedRevision, readUserSelection } from '../connectedUser.ts';
import { serviceSessionUserId } from '../ServiceNode/serviceSessionUserId.ts';

import {
  discoveryTransaction,
  readDiscoveryValue,
} from './makeDiscoveryTransaction.ts';
import {
  RememberedDevelopmentStorage,
  selectDevelopmentStorage,
} from './selectDevelopmentStorage.ts';

const SessionDiscoveryEntry = Schema.Struct({
  localAccountId: Schema.optionalKey(Schema.NonEmptyString),
  reference: Schema.String,
  storageGeneration: Schema.optionalKey(Schema.Int),
  claims: Schema.Record(Schema.String, Schema.Unknown),
  developmentStorage: Schema.optional(RememberedDevelopmentStorage),
});

export function makeSessionDiscovery(entries: 'aggregates' | 'services') {
  async function readEntry(tx: IDBTransaction, key: string, creating = false) {
    const raw = await readDiscoveryValue(tx.objectStore(entries), key);
    if (!creating && raw === undefined && entries === 'aggregates') {
      throw makeZerospinError('node-authentication-cancelled');
    }
    return raw === undefined
      ? undefined
      : Effect.runSync(
          Schema.decodeUnknownEffect(SessionDiscoveryEntry)(raw).pipe(
            mapParseError({
              code: 'node-discovery-incomplete',
              prefix: 'Invalid session discovery entry',
            }),
          ),
        );
  }

  async function checkReference(tx: IDBTransaction, key: string) {
    const entry = await readEntry(tx, key);
    if (
      !entry ||
      (await readDiscoveryValue(
        tx.objectStore('references'),
        entry.reference,
      )) !== key
    ) {
      throw makeZerospinError('node-offline-identity-missing');
    }
    return entry;
  }

  return {
    find(reference: string, revision: number) {
      return discoveryTransaction(
        ['user', 'references', entries],
        'readonly',
        async tx => {
          const selection = await readUserSelection(tx);
          assertSelectedRevision(selection, revision);
          const key = await readDiscoveryValue(
            tx.objectStore('references'),
            reference,
          );
          if (typeof key !== 'string') {
            throw makeZerospinError('node-offline-identity-missing');
          }
          const entry = await checkReference(tx, key);
          if (
            (entries === 'aggregates'
              ? (entry.localAccountId ?? entry.claims.userId)
              : serviceSessionUserId(entry.claims)) !== selection.userId
          ) {
            throw makeZerospinError('node-authentication-identity-mismatch');
          }
          return { ...entry, key };
        },
      );
    },

    check(
      key: string,
      revision: number,
      offline: boolean,
      storageGeneration?: number,
    ) {
      return discoveryTransaction(
        ['user', 'references', entries],
        'readonly',
        async tx => {
          assertSelectedRevision(await readUserSelection(tx), revision);
          const entry = offline
            ? await checkReference(tx, key)
            : entries === 'aggregates'
              ? await readEntry(tx, key)
              : undefined;
          if (
            storageGeneration !== undefined &&
            entry?.storageGeneration !== storageGeneration
          ) {
            throw makeZerospinError('node-authentication-cancelled');
          }
        },
      );
    },

    resolveDatabase(
      key: string,
      revision: number,
      online: boolean,
      proof?: IDevelopmentHistory,
    ) {
      return discoveryTransaction(
        ['user', 'references', entries],
        'readwrite',
        async tx => {
          assertSelectedRevision(await readUserSelection(tx), revision);
          const entry = online
            ? await readEntry(tx, key)
            : await checkReference(tx, key);
          const selected = selectDevelopmentStorage(
            entry?.developmentStorage,
            proof,
            online,
          );
          if (
            entry?.developmentStorage &&
            selected !== entry.developmentStorage
          ) {
            tx.objectStore(entries).put(
              { ...entry, developmentStorage: selected },
              key,
            );
          }
          return selected;
        },
      );
    },

    remember(
      reference: string,
      key: string,
      claims: Readonly<Record<string, unknown>>,
      revision: number,
      proof?: IDevelopmentHistory,
      validateStorage?: (tx: IDBTransaction) => Promise<number>,
      localAccountId?: string,
    ) {
      return discoveryTransaction(
        ['user', 'references', entries],
        'readwrite',
        async tx => {
          const selection = await readUserSelection(tx);
          assertSelectedRevision(selection, revision);
          if (
            selection.userId !==
            (entries === 'services'
              ? serviceSessionUserId(claims)
              : (localAccountId ?? claims.userId))
          ) {
            throw makeZerospinError('node-authentication-identity-mismatch');
          }
          const storageGeneration = await validateStorage?.(tx);
          const prior = await readEntry(tx, key, true);
          const developmentStorage = selectDevelopmentStorage(
            prior?.developmentStorage,
            proof,
            true,
          );
          tx.objectStore(entries).put(
            {
              reference,
              claims,
              developmentStorage,
              ...(localAccountId === undefined ? {} : { localAccountId }),
              ...(storageGeneration === undefined ? {} : { storageGeneration }),
            },
            key,
          );
          tx.objectStore('references').put(key, reference);
        },
      );
    },
  };
}
