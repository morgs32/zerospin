import { RoutePattern } from '@remix-run/route-pattern';
import * as Schema from 'effect/Schema';

import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

import { serviceAgentNodeRepoDbConfig } from './serviceAgentNodeRepoDbConfig.js';

export const serviceAgentNodeRepoMigratableDORepoConfig =
  makeMigratableDORepoConfig({
    migrations: [],
    abbreviation: systemWorkerAbbreviations.serviceAgentNodeRepo,
    keyCodec: Schema.Struct({
      systemId: Schema.String,
      serviceName: Schema.String,
      agentName: Schema.String,
    }),
    namePattern: RoutePattern.parse('/:systemId/:serviceName/:agentName'),
    dbConfig: serviceAgentNodeRepoDbConfig,
  });
