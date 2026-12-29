import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { evaluatedAggregateCommandShape } from '../AggregateVersionChain/evaluatedAggregateCommand.js';

const commands = makeTable({
  name: 'commands',
  shape: evaluatedAggregateCommandShape,
});

// The native host retains only System commands and has no Session indexes.
export const nativeAggregateArchiveDbConfig = makeDbConfig({
  tables: { commands },
});

export const aggregateVersionArchiveDbConfig = makeDbConfig({
  tables: {
    commands,
    actorSubmissions: makeTable({
      name: 'actorSubmissions',
      shape: {
        actorName: primitives.text(),
        identityKey: primitives.text(),
        aggregateIndex: primitives.integer({ primaryKey: true }),
      },
      indexes: [
        {
          name: 'actor_submission',
          columns: ['actorName', 'identityKey', 'aggregateIndex'],
          unique: true,
        },
      ],
    }),
    nodePushes: makeTable({
      name: 'nodePushes',
      shape: {
        nodeId: primitives.text(),
        pushIndex: primitives.integer(),
        aggregateIndex: primitives.integer({ primaryKey: true }),
      },
      indexes: [
        { name: 'node_push', columns: ['nodeId', 'pushIndex'], unique: true },
      ],
    }),
  },
});
