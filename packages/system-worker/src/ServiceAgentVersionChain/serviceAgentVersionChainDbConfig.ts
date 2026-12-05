import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { agentNodeFanoutDbConfig } from '../agentNodeFanout/agentNodeFanoutDbConfig.js';
import { serviceExposedCommandsTable } from '../serviceProjection/serviceExposedCommandsTable.js';

export const serviceAgentExposedCommandsTable = makeTable({
  name: 'exposedCommands',
  shape: {
    ...serviceExposedCommandsTable.shape,
    pushIndex: primitives.integer({ nullable: true }),
  },
});

/** Retained public Agent history and the fixed Node Repo acknowledgement. */
export const serviceAgentVersionChainDbConfig = makeDbConfig({
  tables: {
    ...agentNodeFanoutDbConfig.tables,
    exposedCommands: serviceAgentExposedCommandsTable,
  },
});
