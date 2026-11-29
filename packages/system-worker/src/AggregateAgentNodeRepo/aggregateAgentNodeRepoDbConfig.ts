import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { agentNodeRepoDbConfig } from '../agentNodeRepo/agentNodeRepoDbConfig.js';

/** Frozen commands and materialization progress for this Agent Node. */
export const aggregateAgentNodeRepoDbConfig = makeDbConfig({
  tables: {
    ...agentNodeRepoDbConfig.tables,
    commandDeliveryOutbox: makeTable({
      name: 'commandDeliveryOutbox',
      shape: {
        pushIndex: primitives.integer({ primaryKey: true }),
        id: primitives.id({ abbreviation: 'cmd', unique: true }),
        commandName: primitives.text(),
        contractVersion: primitives.integer(),
        payload: primitives.text(),
        agentVersion: primitives.integer(),
        aggregateVersion: primitives.integer(),
      },
    }),
    materializationHead: makeTable({
      name: 'materializationHead',
      shape: {
        agentVersion: primitives.integer(),
        aggregateVersion: primitives.integer(),
        aggregateIndex: primitives.integer(),
        dispositionChainHash: primitives.text(),
      },
    }),
  },
});
