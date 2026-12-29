import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';

import { retiredAgentSubscriptions } from '../agentSubscriptions/agentSubscriptions.js';

export const aggregateVersionChainDbConfig = makeDbConfig({
  tables: {
    retiredAgentSubscriptions,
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
        aggregateIndex: primitives.integer(),
        commandId: primitives.text({ nullable: true }),
        dispositionChainHash: primitives.text(),
      },
    }),
    archives: makeTable({
      name: 'archives',
      shape: {
        firstAggregateIndex: primitives.integer({ primaryKey: true }),
      },
    }),
    actorSubmissionArchives: makeTable({
      name: 'actorSubmissionArchives',
      shape: {
        actorName: primitives.text(),
        identityKey: primitives.text(),
        firstAggregateIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'actor_submission_archive',
          columns: ['actorName', 'identityKey', 'firstAggregateIndex'],
          unique: true,
        },
      ],
    }),
    nodePushArchives: makeTable({
      name: 'nodePushArchives',
      shape: {
        nodeId: primitives.text(),
        firstAggregateIndex: primitives.integer(),
        firstPushIndex: primitives.integer(),
        lastPushIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'node_push_archive',
          columns: ['nodeId', 'firstAggregateIndex'],
          unique: true,
        },
        {
          name: 'node_push_resume',
          columns: ['nodeId', 'lastPushIndex'],
          unique: true,
        },
      ],
    }),
    actorVersionRepoFanoutSubscribers: makeTable({
      name: 'actorVersionRepoFanoutSubscribers',
      shape: {
        actorName: primitives.text(),
        identityKey: primitives.text(),
        acknowledgedAggregateIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'actor_version_chain_fanout_subscriber_identity',
          columns: ['actorName', 'identityKey'],
          unique: true,
        },
      ],
    }),
    agentVersionChainFanoutSubscribers: makeTable({
      name: 'agentVersionChainFanoutSubscribers',
      shape: {
        agentName: primitives.text(),
        agentVersion: primitives.integer(),
        acknowledgedAggregateIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'agent_version_chain_fanout_subscriber_identity',
          columns: ['agentName', 'agentVersion'],
          unique: true,
        },
      ],
    }),
  },
});
