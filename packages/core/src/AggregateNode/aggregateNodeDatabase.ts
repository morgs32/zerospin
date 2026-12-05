import { makeMigratableNodeDatabase } from '../Node/makeMigratableNodeDatabase.ts';

import {
  aggregateNodeCommands,
  aggregateNodeMetadata,
} from './aggregateNodeTables.ts';

/** Append ordered { id, name, sql } steps here when the connected durable tables change. */
export const aggregateNodeDatabase = makeMigratableNodeDatabase({
  baselineVersion: 25,
  tables: [aggregateNodeMetadata, aggregateNodeCommands],
  migrations: [],
});
