import { RoutePattern } from '@remix-run/route-pattern';
import * as Schema from 'effect/Schema';

import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

import { serviceAgentRepoDbConfig } from './serviceAgentRepoDbConfig.js';

export const serviceAgentRepoMigratableDORepoConfig =
  makeMigratableDORepoConfig({
    migrations: [],
    abbreviation: systemWorkerAbbreviations.serviceAgentRepo,
    keyCodec: Schema.Struct({
      systemId: Schema.String,
      serviceName: Schema.String,
      agentName: Schema.String,
    }),
    namePattern: RoutePattern.parse('/:systemId/:serviceName/:agentName'),
    dbConfig: serviceAgentRepoDbConfig,
  });
