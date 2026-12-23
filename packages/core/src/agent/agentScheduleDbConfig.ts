import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { makeDbConfig } from '../drizzle/make/makeDbConfig/makeDbConfig.ts';
import type { ITx } from '../drizzle/types.ts';

import type { IAggregateAgentRelease, IServiceAgentRelease } from './types.ts';

/** Keep a consumed deadline until the owner changes it. Delivery has its own lifetime. */
export const agentScheduleDbConfig = makeDbConfig({
  tables: {
    agentDeadlines: makeTable({
      name: 'agentDeadlines',
      shape: {
        commandName: primitives.text(),
        resourceId: primitives.text(),
        dueAt: primitives.integer(),
        consumed: primitives.boolean(),
      },
      indexes: [
        {
          name: 'agent_deadline_identity',
          columns: ['commandName', 'resourceId'],
          unique: true,
        },
        {
          name: 'agent_deadline_order',
          columns: ['consumed', 'dueAt', 'commandName', 'resourceId'],
        },
      ],
    }),
  },
});

export type IAgentCheckpoint = Readonly<{
  index: number;
  dispositionChainHash: string;
}>;

export const aggregateAgentScheduleDbConfig = makeDbConfig({
  tables: {
    ...agentScheduleDbConfig.tables,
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

export function makeAggregateAgentCheckpointWriter(
  agent: IAggregateAgentRelease,
) {
  const { schema, tables } = aggregateAgentScheduleDbConfig;
  const encode = Schema.encodeSync(tables.materializationHead.codec);
  return (tx: ITx, checkpoint: IAgentCheckpoint) => {
    const head = encode({
      agentVersion: agent.agentVersion,
      aggregateVersion: agent.aggregateVersion,
      aggregateIndex: checkpoint.index,
      dispositionChainHash: checkpoint.dispositionChainHash,
    });
    tx.delete(schema.materializationHead).run();
    tx.insert(schema.materializationHead).values(head).run();
  };
}

export const serviceAgentScheduleDbConfig = makeDbConfig({
  tables: {
    ...agentScheduleDbConfig.tables,
    materializationHead: makeTable({
      name: 'materializationHead',
      shape: {
        agentVersion: primitives.integer(),
        serviceVersion: primitives.integer(),
        serviceIndex: primitives.integer(),
        dispositionChainHash: primitives.text(),
      },
    }),
  },
});

export function makeServiceAgentCheckpointWriter(agent: IServiceAgentRelease) {
  const { schema, tables } = serviceAgentScheduleDbConfig;
  const encode = Schema.encodeSync(tables.materializationHead.codec);
  return (tx: ITx, checkpoint: IAgentCheckpoint) => {
    const head = encode({
      agentVersion: agent.agentVersion,
      serviceVersion: agent.serviceVersion,
      serviceIndex: checkpoint.index,
      dispositionChainHash: checkpoint.dispositionChainHash,
    });
    tx.delete(schema.materializationHead).run();
    tx.insert(schema.materializationHead).values(head).run();
  };
}
