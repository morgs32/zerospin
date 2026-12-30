import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import type { IDbConfig } from '@zerospin/core/drizzle/types';
import * as Effect from 'effect/Effect';

// oxlint-disable-next-line eslint/no-restricted-imports -- Reopen actual SQLite images without retaining a WASM connection.
import { openMemory } from '../../../../tests/support/openTestDb.ts';

const SQLITE_DESERIALIZE_FREEONCLOSE = 1;
const SQLITE_DESERIALIZE_RESIZEABLE = 2;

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
        const result = client.sqlite3.deserialize(
          client.db,
          'main',
          bytes,
          bytes.length,
          bytes.length,
          SQLITE_DESERIALIZE_FREEONCLOSE | SQLITE_DESERIALIZE_RESIZEABLE,
        );
        if (result !== 0) {
          throw new Error('Could not reopen selection database');
        }
        store.db = makeSqliteDrizzle(client, config);
      }),
    };
    yield* provisionDb({ db: store.db, definition: config.definition });
    return store;
  });
}
