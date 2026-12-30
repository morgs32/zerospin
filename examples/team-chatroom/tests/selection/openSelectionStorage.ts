import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import type { IDbConfig } from '@zerospin/core/drizzle/types';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Reopen actual SQLite images without retaining a WASM connection.
import { openMemory } from '../../../../tests/support/openTestDb.ts';

const SQLITE_DESERIALIZE_FREEONCLOSE = 1;

// Replace both the WASM instance and the connection, retaining only SQLite's image.
export function openSelectionStorage<CONFIG extends IDbConfig>(config: CONFIG) {
  return Effect.gen(function* () {
    let client = yield* Effect.promise(openMemory);
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => client.sqlite3.close(client.db)),
    );
    const store = {
      db: makeSqliteDrizzle(client, config),
      reopen: Effect.promise(async () => {
        const bytes = client.sqlite3.serialize(client.db, 'main');
        const fresh = await openMemory();
        client.sqlite3.close(client.db);
        client = fresh;
        // A directly deserialized wa-sqlite image can fail when an insert
        // needs another page. Restore it into a growable SQLite database.
        const { sqlite3, db } = client;
        const image = sqlite3.open_v2Sync(':memory:');
        try {
          const result = sqlite3.deserialize(
            image,
            'main',
            bytes,
            bytes.length,
            bytes.length,
            SQLITE_DESERIALIZE_FREEONCLOSE,
          );
          if (result !== 0 || sqlite3.backup(db, 'main', image, 'main') !== 0) {
            throw new Error('Could not reopen selection database');
          }
        } finally {
          sqlite3.close(image);
        }
        store.db = makeSqliteDrizzle(client, config);
      }),
    };
    yield* provisionDb({ db: store.db, definition: config.definition });
    return store;
  });
}
