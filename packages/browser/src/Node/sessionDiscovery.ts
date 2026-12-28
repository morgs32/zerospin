import type { IDevelopmentHistory } from '@zerospin/core/Node/DevelopmentHistorySchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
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

const SessionDiscoveryEntry = Schema.Struct({
  localAccountId: Schema.optionalKey(Schema.NonEmptyString),
  reference: Schema.String,
  storageGeneration: Schema.optionalKey(Schema.Int),
  claims: Schema.Record(Schema.String, Schema.Unknown),
  developmentStorage: Schema.optional(RememberedDevelopmentStorage),
});

export function makeSessionDiscovery(
  entries: 'aggregates' | 'services',
  replaceProducer: (
    tx: IDBTransaction,
    scope: string,
    key: string,
  ) => Promise<number>,
  assertProducer: (
    tx: IDBTransaction,
    key: string,
    checked: number,
  ) => Promise<void>,
) {
  async function readEntry(tx: IDBTransaction, key: string, creating = false) {
    const raw = await readDiscoveryValue(tx.objectStore(entries), key);
    if (!creating && raw === undefined) {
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
    // Keep one bounded page with the selected storage generation. User changes
    // clear references and retirement removes the page in the same transaction.
    history(
      key: string,
      revision: number,
      storageGeneration: number,
      page?: (saved: unknown) => unknown,
      checked?: number,
    ) {
      return discoveryTransaction(
        ['user', 'references', entries],
        page === undefined ? 'readonly' : 'readwrite',
        async tx => {
          assertSelectedRevision(await readUserSelection(tx), revision);
          const entry = await readEntry(tx, key);
          if (checked !== undefined) await assertProducer(tx, key, checked);
          if (!entry || (entry.storageGeneration ?? 0) !== storageGeneration) {
            throw makeZerospinError('node-authentication-cancelled');
          }
          const store = tx.objectStore('references');
          const cacheKey = 'command-history:' + key;
          if (page === undefined) return readDiscoveryValue(store, cacheKey);
          store.put(page(await readDiscoveryValue(store, cacheKey)), cacheKey);
          return undefined;
        },
      );
    },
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
          if (entry.reference !== reference) {
            throw makeZerospinError('node-offline-identity-missing');
          }
          if (
            entry.localAccountId !== undefined &&
            entry.localAccountId !== selection.userId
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
            : await readEntry(tx, key);
          if (
            storageGeneration !== undefined &&
            (entry?.storageGeneration ?? 0) !== storageGeneration
          ) {
            throw makeZerospinError('node-authentication-cancelled');
          }
        },
      );
    },

    async resolveDatabase(
      scope: string,
      key: string,
      revision: number,
      online: boolean,
      proof?: IDevelopmentHistory,
      opening?: { producerGeneration: number | undefined },
    ) {
      const { selected, replacement } = await discoveryTransaction(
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
            const replacement = await replaceProducer(tx, scope, key);
            tx.objectStore(entries).put(
              { ...entry, developmentStorage: selected },
              key,
            );
            return { selected, replacement };
          }
          return { selected, replacement: undefined };
        },
      );
      // Only this opening verified the successor. Older checks still name its predecessor.
      if (opening && replacement !== undefined) {
        opening.producerGeneration = replacement;
      }
      return selected;
    },

    remember(
      reference: string,
      key: string,
      claims: Readonly<Record<string, unknown>>,
      localAccountId: string,
      revision: number,
      proof?: IDevelopmentHistory,
      validateStorage?: (tx: IDBTransaction) => Promise<number>,
    ) {
      return discoveryTransaction(
        ['user', 'references', entries],
        'readwrite',
        async tx => {
          const selection = await readUserSelection(tx);
          assertSelectedRevision(selection, revision);
          if (selection.userId !== localAccountId) {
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
              localAccountId,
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
