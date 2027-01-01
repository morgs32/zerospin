import { ContinuationReferenceSchema } from '@zerospin/core/contracts/ContractOperationsSchema';
import { RecordedCommandSchema } from '@zerospin/core/contracts/RecordedCommandSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { aggregateHistoryCommandFields } from '../actorCommandHistory/historyOutcomeRow.js';
import { agentNodeProducerDbConfig } from '../agentNodeProducer/agentNodeProducerDbConfig.js';
import { recordedCommandProducerDbConfig } from '../commandOperations/recordedCommandProducer.js';
import { selectionAssignmentDbConfig } from '../commandOperations/selectionAssignments.js';
import { settlementOutcomeShape } from '../commandOperations/settlementStorage.js';
import {
  commandOutcomeShape,
  pendingCommandOutcomeShape,
} from '../commandOutcomeStorage.js';
import { commandProvenanceShape } from '../commandProvenance.js';
import { scheduledCommandAdmissionsDbConfig } from '../commandSchedule/scheduledCommandAdmissions.js';

export const aggregateChainDbConfig = makeDbConfig({
  tables: {
    commandProgress: makeTable({
      name: 'commandProgress',
      shape: {
        singleton: primitives.integer({ primaryKey: true }),
        aggregateName: primitives.text(),
        admittedThroughIndex: primitives.integer(),
        lastUuidV7: primitives.text({ nullable: true }),
        finalizedThroughIndex: primitives.integer(),
        compactedThroughIndex: primitives.integer(),
      },
    }),
    ...agentNodeProducerDbConfig.tables,
    ...scheduledCommandAdmissionsDbConfig.tables,
    nodeProducers: makeTable({
      name: 'nodeProducers',
      shape: {
        nodeId: primitives.text({ primaryKey: true }),
        lastPushIndex: primitives.integer(),
        lastCommandId: primitives.text({ nullable: true }),
        aggregateVersion: primitives.integer(),
        sessionName: primitives.text(),
        actorName: primitives.text(),
        actorVersion: primitives.integer(),
        claims: primitives.json({
          schema: Schema.Record(Schema.String, Schema.Unknown),
        }),
      },
    }),
    commands: makeTable({
      name: 'commands',
      shape: {
        id: primitives.text(),
        commandName: primitives.text(),
        ...commandProvenanceShape,
        payload: primitives.text(),
        contractVersion: primitives.integer(),
        aggregateVersion: primitives.integer({ nullable: true }),
        aggregateIndex: primitives.integer({ primaryKey: true }),
        ...pendingCommandOutcomeShape,
      },
      indexes: [
        {
          name: 'commands_continuation_position',
          columns: ['origin', 'sourceIndex', 'operationIndex'],
        },
        {
          name: 'commands_node',
          columns: ['nodeId', 'pushIndex'],
          unique: true,
        },
      ],
    }),
    ...recordedCommandProducerDbConfig.tables,
    ...selectionAssignmentDbConfig.tables,
    actorCommandOutbox: makeTable({
      name: 'actorCommandOutbox',
      shape: {
        sourceIndex: primitives.integer({ primaryKey: true }),
        identity: primitives.json({ schema: Schema.JsonObject }),
        command: primitives.json({ schema: aggregateHistoryCommandFields }),
        ...commandOutcomeShape,
      },
    }),
    commandOperationOutbox: makeTable({
      name: 'commandOperationOutbox',
      shape: {
        aggregateIndex: primitives.integer(),
        aggregateVersion: primitives.integer(),
        operationIndex: primitives.integer(),
        parentCommandId: primitives.id({ abbreviation: 'cmd' }),
        command: primitives.json({ schema: RecordedCommandSchema }),
        continuation: primitives.json({
          schema: ContinuationReferenceSchema,
          nullable: true,
        }),
        ...settlementOutcomeShape,
      },
      indexes: [
        {
          name: 'command_operation_order',
          columns: ['aggregateIndex', 'operationIndex'],
          unique: true,
        },
      ],
    }),
    externalInvocationProgress: makeTable({
      name: 'externalInvocationProgress',
      shape: {
        aggregateVersion: primitives.integer({ primaryKey: true }),
        lastEnqueueIndex: primitives.integer(),
        acknowledgedEnqueueIndex: primitives.integer(),
      },
    }),
    pendingExternalOperations: makeTable({
      name: 'pendingExternalOperations',
      shape: {
        parentCommandId: primitives.id({ abbreviation: 'cmd' }),
        operationIndex: primitives.integer(),
        parentAggregateIndex: primitives.integer(),
        aggregateVersion: primitives.integer(),
        externalContractName: primitives.text(),
        externalContractVersion: primitives.integer(),
        enqueueIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'pending_external_operation',
          columns: ['parentCommandId', 'operationIndex'],
          unique: true,
        },
      ],
    }),
    externalOperationOutbox: makeTable({
      name: 'externalOperationOutbox',
      shape: {
        aggregateVersion: primitives.integer(),
        enqueueIndex: primitives.integer(),
        parentCommandId: primitives.id({ abbreviation: 'cmd' }),
        operationIndex: primitives.integer(),
        externalContractName: primitives.text(),
        externalContractVersion: primitives.integer(),
        payload: primitives.json({ schema: Schema.Json }),
        parentAggregateIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'external_invocation_enqueue_order',
          columns: ['aggregateVersion', 'enqueueIndex'],
          unique: true,
        },
      ],
    }),
    replaySubscribers: makeTable({
      name: 'replaySubscribers',
      shape: {
        aggregateVersion: primitives.integer({ primaryKey: true }),
        initializationThroughIndex: primitives.integer(),
        pendingBranchFloor: primitives.integer({ nullable: true }),
        branchFrom: primitives.integer({ nullable: true }),
        rebuildFrom: primitives.integer({ nullable: true }),
        acknowledgedAggregateIndex: primitives.integer(),
      },
    }),
  },
});
