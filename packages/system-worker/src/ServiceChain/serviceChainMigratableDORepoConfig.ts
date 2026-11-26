import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';

import { serviceChainDbConfig } from './serviceChainDbConfig.js';
import { serviceChainName } from './serviceChainName.js';
export const serviceChainMigratableDORepoConfig = makeMigratableDORepoConfig({
  migrations: [],
  ...serviceChainName,
  dbConfig: serviceChainDbConfig,
});
