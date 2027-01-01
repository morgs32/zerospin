import { makeMigratableNodeDatabase } from '../Node/makeMigratableNodeDatabase.ts';

import {
  aggregateNodeCommands,
  aggregateNodeMetadata,
  aggregateSubmissions,
  aggregateView,
} from './aggregateNodeTables.ts';

export const aggregateNodeBaselineVersion = 25;

/** The selected-command socket cannot supply complete original execution outcomes. */
export const aggregateNodeDatabase = makeMigratableNodeDatabase({
  baselineVersion: aggregateNodeBaselineVersion,
  tables: [aggregateNodeMetadata, aggregateNodeCommands],
  migrations: [],
});

/** Only a host with authenticated resource and original-push reads can open this journal. */
export const pagedAggregateNodeDatabase = makeMigratableNodeDatabase({
  baselineVersion: aggregateNodeBaselineVersion,
  publishedBaselineTables: [aggregateNodeMetadata, aggregateNodeCommands],
  tables: [aggregateNodeMetadata, aggregateSubmissions, aggregateView],
  migrations: [
    {
      id: 1,
      name: 'install-confirmed-aggregate-resources',
      sql: [
        'CREATE TABLE "aggregateView" ("slot" integer PRIMARY KEY NOT NULL, "nodeId" text NOT NULL, "nodeIndex" integer NOT NULL, "declarations" text, "sessionLock" text NOT NULL, "view" text)',
        'DELETE FROM commands WHERE pushIndex IS NULL',
        'DROP INDEX commands_final_id',
        'ALTER TABLE commands DROP COLUMN exposedDelta',
        'ALTER TABLE commands ADD COLUMN disposition text',
        'ALTER TABLE commands ADD COLUMN result text',
        'ALTER TABLE commands ADD COLUMN finalizedAt integer',
        'DROP TABLE IF EXISTS nodeReadTableBaseline',
      ],
    },
  ],
});
