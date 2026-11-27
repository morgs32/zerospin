import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { makeZerospinError } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { assertSelectedRevision, readUserSelection } from '../connectedUser.ts';

import {
  discoveryTransaction,
  readDiscoveryValue,
} from './makeDiscoveryTransaction.ts';
import {
  RememberedDevelopmentStorage,
  selectDevelopmentStorage,
} from './selectDevelopmentStorage.ts';

const entrySchema = Schema.Struct({
  reference: Schema.String,
  claims: Schema.Record(Schema.String, Schema.Unknown),
  developmentStorage: Schema.optional(RememberedDevelopmentStorage),
});

export function makeSessionDiscovery(entries: 'aggregates' | 'services') {
  async function readEntry(tx: IDBTransaction, key: string) {
    const raw = await readDiscoveryValue(tx.objectStore(entries), key);
    return raw === undefined
      ? undefined
      : Schema.decodeUnknownSync(entrySchema)(raw);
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
          if (entry.claims.userId !== selection.userId) {
            throw makeZerospinError('node-authentication-identity-mismatch');
          }
          return entry;
        },
      );
    },

    check(key: string, revision: number, offline: boolean) {
      return discoveryTransaction(
        ['user', 'references', entries],
        'readonly',
        async tx => {
          assertSelectedRevision(await readUserSelection(tx), revision);
          if (offline) await checkReference(tx, key);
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
    ) {
      return discoveryTransaction(
        ['user', 'references', entries],
        'readwrite',
        async tx => {
          const selection = await readUserSelection(tx);
          assertSelectedRevision(selection, revision);
          if (selection.userId !== claims.userId) {
            throw makeZerospinError('node-authentication-identity-mismatch');
          }
          const prior = await readEntry(tx, key);
          const developmentStorage = selectDevelopmentStorage(
            prior?.developmentStorage,
            proof,
            true,
          );
          tx.objectStore(entries).put(
            { reference, claims, developmentStorage },
            key,
          );
          tx.objectStore('references').put(key, reference);
        },
      );
    },
  };
}
