import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

export const serviceVersionStreamDbConfig = makeDbConfig({
  tables: {
    resources: makeTable({
      name: 'resources',
      shape: {
        modelName: primitives.text(),
        resourceId: primitives.text(),
        lastIndex: primitives.integer(),
        deleted: primitives.boolean(),
        resource: primitives.json({ schema: Schema.Json, nullable: true }),
      },
      indexes: [
        {
          name: 'resource_identity',
          columns: ['modelName', 'resourceId'],
          unique: true,
        },
        {
          name: 'resource_page',
          columns: ['lastIndex', 'modelName', 'resourceId'],
        },
      ],
    }),
    streamHead: makeTable({
      name: 'streamHead',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        appliedThrough: primitives.integer(),
        dispositionChainHash: primitives.text(),
      },
    }),
  },
});
