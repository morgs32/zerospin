import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { makeMigratableNodeDatabase } from '../Node/makeMigratableNodeDatabase.ts';

import {
  serviceNodeCommands,
  serviceNodeMetadata,
  serviceView,
} from './serviceNodeTables.ts';
import { publishedServiceNodeTables } from './storage/publishedServiceNodeTables.ts';

export const serviceOutcomeMigration = {
  id: 1,
  name: 'retain-original-service-outcome',
  sql: [
    'ALTER TABLE "commands" ADD COLUMN "executedServiceIndex" integer',
    'ALTER TABLE "commands" ADD COLUMN "executedDispositionChainHash" text',
    'ALTER TABLE "commands" ADD COLUMN "disposition" text',
    'ALTER TABLE "commands" ADD COLUMN "result" text',
    'ALTER TABLE "commands" ADD COLUMN "finalizedAt" integer',
  ],
} as const;

export const serviceNodeDatabase = makeMigratableNodeDatabase({
  baselineVersion: 23,
  publishedBaselineTables: [
    publishedServiceNodeTables.metadata,
    publishedServiceNodeTables.commands,
  ],
  tables: [serviceNodeMetadata, serviceNodeCommands, serviceView],
  migrations: [
    serviceOutcomeMigration,
    {
      id: 2,
      name: 'install-confirmed-service-resources',
      sql: [
        'CREATE TABLE "serviceView" ("slot" integer PRIMARY KEY NOT NULL, "nodeId" text NOT NULL, "nodeIndex" integer NOT NULL, "declarations" text, "view" text)',
        'INSERT INTO serviceView (slot, nodeId, nodeIndex) SELECT 1, nodeId, (SELECT COALESCE(MAX(nodeIndex), 0) FROM commands) FROM nodeMetadata',
        'DELETE FROM commands WHERE pushIndex IS NULL',
        'DROP TABLE IF EXISTS nodeReadTableBaseline',
      ],
    },
  ],
});

/** A selected final never proves a result or finalization time. Do not upgrade it into a pending original. */
export async function verifyServiceOutcomeUpgrade(db: SqliteRemoteDatabase) {
  const [version] = await db.values<[number]>(sql`PRAGMA user_version`);
  if (version?.[0] !== 23) return;
  const [missing] = await db.values<[number]>(sql`
    SELECT original.pushIndex FROM commands AS original
    JOIN commands AS selected ON selected.id = original.id
    WHERE original.pushIndex IS NOT NULL AND selected.serviceIndex IS NOT NULL
    ORDER BY original.pushIndex LIMIT 1
  `);
  if (missing) {
    throw makeZerospinError({
      code: 'node-storage-upgrade-outcome-missing',
      message: `Service push ${missing[0]} requires its original result and finalization time before this Node can upgrade.`,
    });
  }
}
