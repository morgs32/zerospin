import { makeMigratableNodeDatabase } from '../Node/makeMigratableNodeDatabase.ts';

import {
  serviceNodeCommands,
  serviceNodeMetadata,
} from './serviceNodeTables.ts';

/** Append ordered { id, name, sql } steps here when the connected durable tables change. */
export const serviceNodeDatabase = makeMigratableNodeDatabase({
  baselineVersion: 23,
  tables: [serviceNodeMetadata, serviceNodeCommands],
  migrations: [],
});
