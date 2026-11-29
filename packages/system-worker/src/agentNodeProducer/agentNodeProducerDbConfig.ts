import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

/** A stopped installation retains its retired version with no active producer position. */
export const agentNodeProducerDbConfig = makeDbConfig({
  tables: {
    agentNodeProducers: makeTable({
      name: 'agentNodeProducers',
      shape: {
        agentName: primitives.text({ primaryKey: true }),
        agentVersion: primitives.integer(),
        lastPushIndex: primitives.integer({ nullable: true }),
      },
    }),
  },
});
