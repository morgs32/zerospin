import { makeMigratableNodeDatabase } from '@zerospin/core/Node/makeMigratableNodeDatabase';
import { serviceOutcomeMigration } from '@zerospin/core/ServiceNode/serviceNodeDatabase';
import {
  serviceNodeCommands,
  serviceNodeMetadata,
} from '@zerospin/core/ServiceNode/serviceNodeTables';
import { publishedServiceNodeTables } from '@zerospin/core/ServiceNode/storage/publishedServiceNodeTables';

export const legacyServiceNodeDatabase = makeMigratableNodeDatabase({
  baselineVersion: 23,
  publishedBaselineTables: [
    publishedServiceNodeTables.metadata,
    publishedServiceNodeTables.commands,
  ],
  tables: [serviceNodeMetadata, serviceNodeCommands],
  migrations: [serviceOutcomeMigration],
});
