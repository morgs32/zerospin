import { pendingAgentWakesDbConfig } from '@zerospin/core/agent/pendingAgentWakesDbConfig';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { AgentMaterializedTablesSchema } from './agentMaterializedTables.js';

/** Fixed pending-wake, initialization and producer bookkeeping shared by both Agent execution Repos. */
export const agentNodeRepoDbConfig = makeDbConfig({
  tables: {
    ...pendingAgentWakesDbConfig.tables,
    initializationState: makeTable({
      name: 'initializationState',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        agentVersion: primitives.integer(),
        binding: primitives.json({ schema: Schema.Json }),
        status: primitives.enum({
          values: [
            'initializing',
            'ready',
            'initializationFailed',
            'stopping',
            'stopped',
          ],
        }),
        error: primitives.text({ nullable: true }),
        materializedTables: primitives.json({
          schema: AgentMaterializedTablesSchema,
        }),
      },
    }),
    producerPosition: makeTable({
      name: 'producerPosition',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        lastPushIndex: primitives.integer(),
      },
    }),
  },
});
