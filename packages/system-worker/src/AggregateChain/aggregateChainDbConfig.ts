import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { FailedContinuationPayloadSchema } from '@zerospin/core/contracts/ContinuationPayloadSchema';
import { RecordedCommandSchema } from '@zerospin/core/contracts/RecordedCommandSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { PublicFailureSchema } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { agentNodeProducerDbConfig } from '../agentNodeProducer/agentNodeProducerDbConfig.js';
import { recordedCommandProducerDbConfig } from '../commandOperations/recordedCommandProducer.js';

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
    sessionGrants: makeTable({
      name: 'sessionGrants',
      shape: {
        grantId: primitives.text({ primaryKey: true }),
        actorName: primitives.text(),
        userId: primitives.text(),
        startedAt: primitives.integer(),
        endedAt: primitives.integer({ nullable: true }),
      },
      indexes: [
        {
          name: 'session_grant_start',
          columns: ['actorName', 'userId', 'startedAt'],
          unique: true,
        },
      ],
    }),
    nodeProducers: makeTable({
      name: 'nodeProducers',
      shape: {
        nodeId: primitives.text({ primaryKey: true }),
        grantId: primitives.text({ nullable: true }),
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
        parentCommandId: primitives.text({ nullable: true }),
        operationIndex: primitives.integer({ nullable: true }),
        payload: primitives.text({ nullable: true }),
        payloadFailure: primitives.json({
          schema: PublicFailureSchema,
          nullable: true,
        }),
        contractVersion: primitives.integer(),
        aggregateVersion: primitives.integer(),
        nodeId: primitives.text({ nullable: true }),
        kind: primitives.enum({ values: ['actor', 'agent', 'system'] }),
        actorName: primitives.text({ nullable: true }),
        actorVersion: primitives.integer({ nullable: true }),
        claims: primitives.json({
          schema: Schema.Record(Schema.String, Schema.Unknown),
          nullable: true,
        }),
        agentName: primitives.text({ nullable: true }),
        agentVersion: primitives.integer({ nullable: true }),
        sessionName: primitives.text({ nullable: true }),
        pushIndex: primitives.integer({ nullable: true }),
        aggregateIndex: primitives.integer({ primaryKey: true }),
        outcome: primitives.json({
          schema: CommandOutcomeSchema,
          nullable: true,
        }),
      },
      indexes: [
        {
          name: 'commands_external_origin',
          columns: ['parentCommandId', 'operationIndex'],
          unique: true,
        },
        {
          name: 'commands_node',
          columns: ['nodeId', 'pushIndex'],
          unique: true,
        },
      ],
    }),
    ...recordedCommandProducerDbConfig.tables,
    commandOperationOutbox: makeTable({
      name: 'commandOperationOutbox',
      shape: {
        aggregateIndex: primitives.integer(),
        aggregateVersion: primitives.integer(),
        operationIndex: primitives.integer(),
        command: primitives.json({ schema: RecordedCommandSchema }),
        destinationOutcome: primitives.json({
          schema: CommandOutcomeSchema,
          nullable: true,
        }),
        continuationFailure: primitives.json({
          schema: FailedContinuationPayloadSchema,
          nullable: true,
        }),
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
