import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { retiredAgentSubscriptions } from '../agentSubscriptions/agentSubscriptions.js';

import { evaluatedServiceCommandShape } from './evaluatedServiceCommand.js';

export const serviceVersionChainDbConfig = makeDbConfig({
  tables: {
    retiredAgentSubscriptions,
    commands: makeTable({
      name: 'commands',
      shape: evaluatedServiceCommandShape,
    }),
    branchPoint: makeTable({
      name: 'branchPoint',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        predecessorVersion: primitives.integer(),
        caughtUpThrough: primitives.integer(),
        dispositionChainHash: primitives.text(),
      },
    }),
    historyHead: makeTable({
      name: 'historyHead',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        serviceIndex: primitives.integer(),
        commandId: primitives.text({ nullable: true }),
        dispositionChainHash: primitives.text(),
      },
    }),
    archives: makeTable({
      name: 'archives',
      shape: { firstServiceIndex: primitives.integer({ primaryKey: true }) },
    }),
    archiveFanoutSubscribers: makeTable({
      name: 'archiveFanoutSubscribers',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        acknowledgedServiceIndex: primitives.integer(),
      },
    }),
    agentVersionRepoFanoutSubscribers: makeTable({
      name: 'agentVersionRepoFanoutSubscribers',
      shape: {
        agentName: primitives.text(),
        agentVersion: primitives.integer(),
        acknowledgedServiceIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'agent_version_repo_fanout_subscriber_identity',
          columns: ['agentName', 'agentVersion'],
          unique: true,
        },
      ],
    }),
    actorVersionRepoFanoutSubscribers: makeTable({
      name: 'actorVersionRepoFanoutSubscribers',
      shape: {
        actorName: primitives.text(),
        projectionKey: primitives.text(),
        acknowledgedServiceIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'actor_version_repo_fanout_subscriber_identity',
          columns: ['actorName', 'projectionKey'],
          unique: true,
        },
      ],
    }),
  },
});
