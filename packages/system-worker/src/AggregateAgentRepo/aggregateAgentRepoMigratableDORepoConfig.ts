import { RoutePattern } from '@remix-run/route-pattern';
import * as Schema from 'effect/Schema';

import { makeMigratableDORepoConfig } from '../makeMigratableDORepo/makeMigratableDORepoConfig.js';
import { systemWorkerAbbreviations } from '../systemWorkerAbbreviations.js';

import { aggregateAgentRepoDbConfig } from './aggregateAgentRepoDbConfig.js';

export const aggregateAgentRepoMigratableDORepoConfig =
  makeMigratableDORepoConfig({
    migrations: [],
    abbreviation: systemWorkerAbbreviations.aggregateAgentRepo,
    keyCodec: Schema.Struct({
      systemId: Schema.String,
      aggregateId: Schema.String,
      aggregateName: Schema.String,
      agentName: Schema.String,
    }),
    namePattern: RoutePattern.parse(
      '/:systemId/:aggregateName/:aggregateId/:agentName',
    ),
    dbConfig: aggregateAgentRepoDbConfig,
  });
