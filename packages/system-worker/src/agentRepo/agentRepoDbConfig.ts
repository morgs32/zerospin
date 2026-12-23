import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { AgentMaterializedTablesSchema } from './agentMaterializedTables.js';

/** Fixed initialization and producer bookkeeping shared by both Agent execution Repos. */
export const agentRepoDbConfig = makeDbConfig({
  tables: {
    initializationState: makeTable({
      name: 'initializationState',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        agentVersion: primitives.integer(),
        binding: primitives.json({ schema: Schema.Json }),
        status: primitives.enum({
          values: [
            'initializing',
            'enrolling',
            'activating',
            'ready',
            'initializationFailed',
            'stopped',
          ],
        }),
        error: primitives.text({ nullable: true }),
        materializedTables: primitives.json({
          schema: AgentMaterializedTablesSchema,
        }),
      },
    }),
    importCursor: makeTable({
      name: 'importCursor',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        lastIndex: primitives.integer(),
        modelName: primitives.text(),
        resourceId: primitives.text(),
      },
    }),
    importResources: makeTable({
      name: 'importResources',
      shape: {
        modelName: primitives.text(),
        resourceId: primitives.text(),
        fields: primitives.text(),
      },
      indexes: [
        {
          name: 'import_resource_identity',
          columns: ['modelName', 'resourceId'],
          unique: true,
        },
      ],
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
