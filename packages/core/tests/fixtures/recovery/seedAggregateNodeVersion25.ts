import { aggregateNodeDatabase } from '@zerospin/core/AggregateNode/aggregateNodeDatabase';
import { AggregateNodeStorage } from '@zerospin/core/AggregateNode/AggregateNodeStorage';
import { aggregateNodeTables } from '@zerospin/core/AggregateNode/aggregateNodeTables';
import type {
  IAggregateNodeBaseline,
  IAggregateNodeDefinition,
} from '@zerospin/core/AggregateNode/types';
import { SessionIdentityClaimsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { makeNodeSqlGate } from '@zerospin/core/Node/makeNodeSqlGate';
import {
  connectedReadDeclarations,
  retainConnectedReadBaselineTx,
} from '@zerospin/core/Node/rebuildConnectedReadTables';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';
import * as Schema from 'effect/Schema';

/** Materialize a new disposable v25 database without opening an old Node runtime. */
export async function seedAggregateNodeVersion25(props: {
  db: SqliteRemoteDatabase;
  definition: IAggregateNodeDefinition;
  session: IAggregateSessionDefinition;
  baseline: IAggregateNodeBaseline;
  pushPaused?: boolean;
}) {
  const { db, definition, session, baseline, pushPaused } = props;
  const gate = makeNodeSqlGate(db, cause => {
    throw cause;
  });
  const storage = new AggregateNodeStorage(db, definition, session);
  storage.nodeTables = aggregateNodeTables;
  const retainedSessionKey = await sessionKey(definition.identity);
  await aggregateNodeDatabase.initializeSchema(db, {
    transaction: gate.transaction,
    create: true,
    readTables: storage.readTableDefinitions,
    async verifyBinding() {
      throw new Error('Expected fresh v25 fixture storage');
    },
    initializeProducer: () =>
      storage.insertProducer(retainedSessionKey, pushPaused),
  });

  return gate.transaction(async () => {
    for (const table of storage.readTableDefinitions) {
      await db.run(sql.raw(table.createTable));
      for (const index of table.indexes) {
        await db.run(sql.raw(index.sql));
      }
    }
    await db.run(sql`
      CREATE TABLE nodeReadTableBaseline (
        slot integer PRIMARY KEY NOT NULL,
        nodeId text NOT NULL,
        position integer NOT NULL,
        dispositionChainHash text NOT NULL,
        resolvedThrough integer NOT NULL,
        declarations text NOT NULL,
        resources text NOT NULL
      )
    `);
    const nodeId = await storage.initializeBaselineTx(baseline);
    await retainConnectedReadBaselineTx(
      db,
      nodeId,
      connectedReadDeclarations(storage.readTableDefinitions, session.models),
      { ...baseline, position: baseline.aggregateIndex },
      Schema.decodeUnknownSync(SessionIdentityClaimsSchema)(
        definition.identity.claims,
      ).projection,
    );
    return nodeId;
  });
}
