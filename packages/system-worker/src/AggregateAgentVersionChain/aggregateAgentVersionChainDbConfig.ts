import { aggregateExposedCommandsTable } from '@zerospin/core/aggregateSession/aggregateExposedCommandsTable';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { agentNodeFanoutDbConfig } from '../agentNodeFanout/agentNodeFanoutDbConfig.js';

export const aggregateAgentExposedCommandsTable = makeTable({
  name: 'exposedCommands',
  shape: {
    ...aggregateExposedCommandsTable.shape,
    pushIndex: primitives.integer({ nullable: true }),
  },
  indexes: [{ name: 'exposedCommands_id', columns: ['id'], unique: true }],
});

/** Retained public Agent history and the fixed Node Repo acknowledgement. */
export const aggregateAgentVersionChainDbConfig = makeDbConfig({
  tables: {
    ...agentNodeFanoutDbConfig.tables,
    exposedCommands: aggregateAgentExposedCommandsTable,
  },
});
