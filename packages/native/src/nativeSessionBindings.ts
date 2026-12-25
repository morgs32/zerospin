import { SessionIdentityClaimsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import { validateDbSchema } from '@zerospin/core/drizzle/provisionDb/validateDbSchema';
import { makeTable, primitives } from '@zerospin/shapes';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { nativeSqliteExists, openNativeSqlite } from './openNativeSqlite.ts';

const bindings = makeDbConfig({
  tables: {
    sessions: makeTable({
      name: 'sessions',
      shape: {
        sessionKey: primitives.text({ primaryKey: true }),
        generation: primitives.integer(),
        claims: primitives.json({
          schema: SessionIdentityClaimsSchema,
          nullable: true,
        }),
      },
    }),
  },
});
const { sessions } = bindings.schema;
const hasSchema = sql`SELECT 1 FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' LIMIT 1`;

/** The lock and expected identity locate a binding. Only an authenticated open can create it. */
export function readNativeSessionBinding(key: string) {
  if (!nativeSqliteExists('native_sessions')) return;
  const client = openNativeSqlite('native_sessions', { readOnly: true });
  try {
    const db = makeSqliteDrizzle(client, bindings);
    if (!db.get(hasSchema)) return;
    Effect.runSync(validateDbSchema(db, { definition: bindings.definition }));
    const row = db
      .select()
      .from(sessions)
      .where(eq(sessions.sessionKey, key))
      .get();
    return row && Effect.runSync(bindings.tables.sessions.decodeRow(row));
  } finally {
    client.sqlite3.close(client.db);
  }
}

export function saveNativeSessionBinding(
  sessionKey: string,
  generation: number,
  claims: typeof SessionIdentityClaimsSchema.Type | null,
) {
  const row = Effect.runSync(
    bindings.tables.sessions.encodeRow({ sessionKey, generation, claims }),
  );
  const client = openNativeSqlite('native_sessions');
  try {
    const db = makeSqliteDrizzle(client, bindings);
    if (db.get(hasSchema)) {
      Effect.runSync(validateDbSchema(db, { definition: bindings.definition }));
    } else {
      Effect.runSync(provisionDb({ db, definition: bindings.definition }));
    }
    db.insert(sessions)
      .values(row)
      .onConflictDoUpdate({ target: sessions.sessionKey, set: row })
      .run();
  } finally {
    client.sqlite3.close(client.db);
  }
}
