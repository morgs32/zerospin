import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import type { SqliteRemoteDatabase } from 'drizzle-orm/sqlite-proxy';

import { makeMigratableNodeDatabase } from '../Node/makeMigratableNodeDatabase.ts';

import {
  serviceNodeCommands,
  serviceNodeMetadata,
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
  tables: [serviceNodeMetadata, serviceNodeCommands],
  migrations: [serviceOutcomeMigration],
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
