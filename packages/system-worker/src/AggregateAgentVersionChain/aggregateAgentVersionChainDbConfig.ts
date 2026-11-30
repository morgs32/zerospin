import { aggregateExposedCommandsTable } from '@zerospin/core/aggregateSession/aggregateExposedCommandsTable';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';

import { agentNodeFanoutDbConfig } from '../agentNodeFanout/agentNodeFanoutDbConfig.js';

/** Retained public Agent history and the fixed Node Repo acknowledgement. */
export const aggregateAgentVersionChainDbConfig = makeDbConfig({
  tables: {
    ...agentNodeFanoutDbConfig.tables,
    exposedCommands: aggregateExposedCommandsTable,
  },
});
