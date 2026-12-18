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
  grantId: Schema.optionalKey(Schema.NonEmptyString),
  grantScope: Schema.optionalKey(Schema.NonEmptyString),
  reference: Schema.String,
  claims: Schema.Record(Schema.String, Schema.Unknown),
  developmentStorage: Schema.optional(RememberedDevelopmentStorage),
});

const grantState = Schema.Struct({
  version: Schema.Number,
  grantId: Schema.optionalKey(Schema.NonEmptyString),
});

// Shared by all releases, session definitions and claims for one Actor grant.
export async function readGrantState(tx: IDBTransaction, scope: string) {
  const value = await readDiscoveryValue(tx.objectStore('user'), scope);
  return value === undefined
    ? { version: 0, grantId: undefined }
    : Schema.decodeUnknownSync(grantState)(value);
}

export function makeSessionDiscovery(entries: 'aggregates' | 'services') {
  async function readEntry(tx: IDBTransaction, key: string) {
    const raw = await readDiscoveryValue(tx.objectStore(entries), key);
    if (
      raw !== null &&
      typeof raw === 'object' &&
      'retired' in raw &&
      raw.retired === true
    ) {
      throw makeZerospinError('session-access-revoked');
    }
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
          else if (entries === 'aggregates') await readEntry(tx, key);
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
      grant?: { grantId: string; grantScope: string },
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
          if (grant) {
            const current = await readGrantState(tx, grant.grantScope);
            if (current.version === 0) {
              tx.objectStore('user').put(
                { version: 1, grantId: grant.grantId },
                grant.grantScope,
              );
            } else if (current.grantId !== grant.grantId) {
              throw makeZerospinError('session-access-revoked');
            }
          }
          const prior = await readEntry(tx, key);
          const developmentStorage = selectDevelopmentStorage(
            prior?.developmentStorage,
            proof,
            true,
          );
          tx.objectStore(entries).put(
            { reference, claims, developmentStorage, ...grant },
            key,
          );
          tx.objectStore('references').put(key, reference);
        },
      );
    },
  };
}
