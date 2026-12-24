import { aggregateAgentScheduleDbConfig } from '@zerospin/core/agent/agentScheduleDbConfig';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { agentRepoDbConfig } from '../agentRepo/agentRepoDbConfig.js';

/** Frozen commands and materialization progress for this AgentRepo. */
export const aggregateAgentRepoDbConfig = makeDbConfig({
  tables: {
    ...agentRepoDbConfig.tables,
    commandDeliveryOutbox: makeTable({
      name: 'commandDeliveryOutbox',
      shape: {
        pushIndex: primitives.integer({ primaryKey: true }),
        commandName: primitives.text(),
        contractVersion: primitives.integer(),
        payload: primitives.text(),
        agentVersion: primitives.integer(),
        aggregateVersion: primitives.integer(),
      },
    }),
    ...aggregateAgentScheduleDbConfig.tables,
  },
});
