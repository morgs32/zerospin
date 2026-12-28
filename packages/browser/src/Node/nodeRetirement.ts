import {
  isZerospinError,
  makeZerospinError,
  mapParseError,
  type IFrameworkError,
} from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { assertSelectedRevision, readUserSelection } from '../connectedUser.ts';

import {
  discoveryTransaction,
  readDiscoveryValue,
} from './makeDiscoveryTransaction.ts';
import { makeNodeNamespaceLease } from './makeNodeNamespaceLease.ts';
import {
  NodeGeneration,
  NodeStorageKey,
  readNodeGeneration,
  type aggregateJournals,
} from './nodeJournals.ts';
import { recreateNodeStorage } from './recreateNodeStorage.ts';

const Storage = Schema.Struct({
  generation: NodeGeneration,
  producerGeneration: NodeGeneration,
  pending: Schema.optionalKey(
    Schema.Struct({
      keys: Schema.Array(NodeStorageKey),
      applicationFiles: Schema.Boolean,
      storageGeneration: NodeGeneration,
    }),
  ),
});
// A damaged development history must not hide the owner of the SQLite file.
const Owner = Schema.Struct({
  localAccountId: Schema.optionalKey(Schema.NonEmptyString),
  reference: Schema.String,
  storageGeneration: Schema.optionalKey(NodeGeneration),
});
const Denial = Schema.Struct({
  identity: Schema.Record(Schema.String, Schema.Json),
});

export function isSessionDenial(
  error: unknown,
): error is IFrameworkError & { code: 'session-access-revoked' } {
  return (
    isZerospinError(error) &&
    !('scope' in error) &&
    error.code === 'session-access-revoked'
  );
}

export function deniedSessionIdentity(error: unknown) {
  if (!isSessionDenial(error)) return;
  const result = Schema.decodeUnknownOption(Denial, {
    onExcessProperty: 'error',
  })(error.extra);
  return result._tag === 'Some' ? result.value.identity : undefined;
}

type IStorageSubject = {
  revision: number;
  userId: string;
  storageGeneration: number;
};
type ICleanup = (generation: number, key: string) => Promise<void>;

interface IPreviousSession {
  reference: string;
  scope?: string;
}

/** Never clean up or replace a producer under a different Session lock. */
async function assertUpgradeReady(
  tx: IDBTransaction,
  previous: IPreviousSession,
) {
  // Deletion unlinks discovery first. Check its original storage scope as well.
  if (previous.scope) {
    const state = await readDiscoveryValue(
      tx.objectStore('user'),
      previous.scope,
    );
    if (state !== undefined && (!Schema.is(Storage)(state) || state.pending)) {
      throw makeZerospinError({
        code: 'node-discovery-incomplete',
        message:
          'Finish the interrupted Aggregate deletion with the previous runtime before reopening.',
      });
    }
  }
  const key = await readDiscoveryValue(
    tx.objectStore('references'),
    previous.reference,
  );
  if (key !== undefined) {
    throw makeZerospinError({
      code: 'node-storage-upgrade-identity-required',
      message:
        'Use the previous runtime to submit pending work for this Session, wait for the outcomes and sign out there before reopening.',
    });
  }
}

function decodeOwner(value: unknown) {
  return Effect.runSync(
    Schema.decodeUnknownEffect(Owner)(value).pipe(
      mapParseError({
        code: 'node-discovery-incomplete',
        prefix: 'Invalid Node storage owner',
      }),
    ),
  );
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
            prefix: 'Invalid Node storage state',
          }),
        ),
      );
}

/*
 * The routing reference is known before authentication. Only the complete
 * verified key identifies the producer. Compare its own retirement and repair
 * counters so one organization cannot invalidate a peer on the same route.
 */
export function makeNodeRetirement(props: {
  entries: 'aggregates' | 'services';
  namespace(key: string): string;
  journals: typeof aggregateJournals;
}) {
  const { entries, namespace, journals } = props;
  const producerKey = (key: string) => namespace(key) + ':replacement';
  async function assertCurrent(
    tx: IDBTransaction,
    key: string,
    generation: number,
  ) {
    const retired = await readNodeGeneration(
      tx,
      journals.retiredJournalKey(key),
    );
    if (typeof retired === 'number' && generation <= retired) {
      throw makeZerospinError('session-access-revoked');
    }
    return generation;
  }

  // Commit the unlink and its cleanup intent before waiting for SQLite handles.
  // A new open completes an interrupted cleanup under the same Web Lock.
  async function clean(
    subject: IStorageSubject,
    scope: string,
    cleanup?: ICleanup,
    denial?: {
      key: string;
      producerGeneration: number;
      isCurrent?: (() => boolean) | undefined;
    },
  ) {
    const { revision, userId, storageGeneration } = subject;
    await navigator.locks.request(scope, async () => {
      // A second identity may be denied while the first cleanup is interrupted.
      // Finish that deletion first, then apply this decision to its own key.
      let applied = false;
      do {
        const state = await discoveryTransaction(
          ['user', entries, 'references'],
          'readwrite',
          async tx => {
            const selected = await readUserSelection(tx);
            assertSelectedRevision(selected, revision);
            if (selected.userId !== userId) {
              throw makeZerospinError('node-authentication-identity-mismatch');
            }
            const current = await readStorage(tx, scope);
            if (current.pending) return current;
            applied = true;
            if (!denial) return current;
            const { key, producerGeneration, isCurrent } = denial;
            if (!Schema.is(NodeStorageKey)(key)) {
              throw makeZerospinError('node-discovery-incomplete');
            }
            const user = tx.objectStore('user');
            const changed = await readNodeGeneration(tx, producerKey(key));
            if (typeof changed === 'number' && changed > producerGeneration) {
              return;
            }
            const store = tx.objectStore(entries);
            const raw = await readDiscoveryValue(store, key);
            if (raw === undefined) return;
            const owner = decodeOwner(raw);
            if (
              (owner.localAccountId !== undefined &&
                owner.localAccountId !== userId) ||
              (owner.storageGeneration ?? 0) > storageGeneration
            ) {
              return;
            }
            const references = tx.objectStore('references');
            const published = await readDiscoveryValue(
              references,
              owner.reference,
            );
            if (isCurrent && !isCurrent()) return;
            if (published === key) references.delete(owner.reference);
            references.delete('command-history:' + key);
            store.delete(key);
            const next = {
              generation: current.generation + 1,
              producerGeneration: current.producerGeneration + 1,
              pending: {
                keys: [key],
                applicationFiles: cleanup !== undefined,
                storageGeneration: owner.storageGeneration ?? 0,
              },
            };
            user.put(current.generation, journals.retiredJournalKey(key));
            user.put(next.producerGeneration, producerKey(key));
            user.put(next, scope);
            return next;
          },
        );
        if (!state?.pending) return;
        const { keys, applicationFiles } = state.pending;
        const generation = state.pending.storageGeneration;
        const channel = new BroadcastChannel(journals.retirementChannel);
        channel.postMessage({ keys, generation });
        channel.close();
        for (const key of keys) {
          const name = namespace(key);
          const lease = makeNodeNamespaceLease(name);
          try {
            await lease.ready;
            for (const db of await indexedDB.databases()) {
              if (db.name === name || db.name?.startsWith(name + '/history/')) {
                await recreateNodeStorage(db.name, () => {});
              }
            }
            if (applicationFiles) {
              if (!cleanup) {
                throw makeZerospinError('node-discovery-incomplete');
              }
              await cleanup(generation, key);
            }
          } finally {
            await lease.close();
          }
        }
        await discoveryTransaction(['user'], 'readwrite', async tx => {
          const current = await readStorage(tx, scope);
          tx.objectStore('user').put(
            {
              generation: current.generation,
              producerGeneration: current.producerGeneration,
            },
            scope,
          );
        });
      } while (denial && !applied);
    });
  }
  // History selection and its producer fence must become visible in the same transaction.
  async function replaceProducer(
    tx: IDBTransaction,
    scope: string,
    key: string,
  ) {
    const current = await readStorage(tx, scope);
    tx.objectStore('references').delete('command-history:' + key);
    const producerGeneration = current.producerGeneration + 1;
    tx.objectStore('user').put({ ...current, producerGeneration }, scope);
    tx.objectStore('user').put(producerGeneration, producerKey(key));
    return producerGeneration;
  }
  return {
    replaceProducer,
    async assertProducer(tx: IDBTransaction, key: string, checked: number) {
      const changed = await readNodeGeneration(tx, producerKey(key));
      if (changed !== undefined && changed > checked) {
        throw makeZerospinError('node-development-history-replaced');
      }
    },
    clean,
    assertCurrent,
    async prepare(
      subject: IStorageSubject,
      scope: string,
      previousLocks: readonly IPreviousSession[],
      cleanup?: ICleanup,
    ) {
      const current = await discoveryTransaction(
        ['user', 'references'],
        'readonly',
        async tx => {
          assertSelectedRevision(await readUserSelection(tx), subject.revision);
          for (const previous of previousLocks) {
            await assertUpgradeReady(tx, previous);
          }
          return readStorage(tx, scope);
        },
      );
      if (current.generation < subject.storageGeneration) {
        throw makeZerospinError('node-authentication-cancelled');
      }
      if (current.pending) await clean(subject, scope, cleanup);
      return { scope, producerGeneration: current.producerGeneration };
    },
    generation(scope: string) {
      return discoveryTransaction(['user'], 'readonly', async tx => {
        const [current] = await Promise.all([
          readStorage(tx, scope),
          journals.clearRetired(tx),
        ]);
        return current.generation;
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
      key: string;
      revision: number;
      storageGeneration: number;
    }) {
      const { scope, key, revision, storageGeneration } = props;
      return discoveryTransaction(
        ['user', 'references'],
        'readwrite',
        async tx => {
          assertSelectedRevision(await readUserSelection(tx), revision);
          await assertCurrent(tx, key, storageGeneration);
          await replaceProducer(tx, scope, key);
        },
      );
    },
    publish(
      revision: number,
      generation: number,
      key: string,
      deliver: () => void,
    ) {
      return discoveryTransaction(['user'], 'readonly', async tx => {
        assertSelectedRevision(await readUserSelection(tx), revision);
        await assertCurrent(tx, key, generation);
        deliver();
      });
    },
    reserve(
      subject: IStorageSubject,
      reference: string,
      key: string,
      claims: Readonly<Record<string, unknown>>,
    ) {
      return discoveryTransaction(['user', entries], 'readwrite', async tx => {
        const selected = await readUserSelection(tx);
        assertSelectedRevision(selected, subject.revision);
        if (selected.userId !== subject.userId) {
          throw makeZerospinError('node-authentication-identity-mismatch');
        }
        await assertCurrent(tx, key, subject.storageGeneration);
        const store = tx.objectStore(entries);
        const raw = await readDiscoveryValue(store, key);
        if (raw !== undefined) {
          const owner = decodeOwner(raw);
          if (
            (owner.storageGeneration ?? 0) > subject.storageGeneration ||
            (owner.localAccountId !== undefined &&
              owner.localAccountId !== subject.userId)
          ) {
            throw makeZerospinError('node-authentication-cancelled');
          }
          return owner.storageGeneration ?? 0;
        }
        store.put(
          {
            reference,
            claims,
            storageGeneration: subject.storageGeneration,
            localAccountId: subject.userId,
          },
          key,
        );
        return subject.storageGeneration;
      });
    },
  };
}
