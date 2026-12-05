import { CommandOutcomeSchema } from '@zerospin/core/contracts/CommandOutcomeSchema';
import { FailedContinuationPayloadSchema } from '@zerospin/core/contracts/ContinuationPayloadSchema';
import { RecordedCommandSchema } from '@zerospin/core/contracts/RecordedCommandSchema';
import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { PublicFailureSchema } from '@zerospin/error';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { agentNodeProducerDbConfig } from '../agentNodeProducer/agentNodeProducerDbConfig.js';

export const serviceChainDbConfig = makeDbConfig({
  tables: {
    admissionPosition: makeTable({
      name: 'admissionPosition',
      shape: {
        singleton: primitives.integer({ primaryKey: true }),
        lastIndex: primitives.integer(),
        lastUuidV7: primitives.text(),
      },
    }),
    finalizedPosition: makeTable({
      name: 'finalizedPosition',
      shape: {
        singleton: primitives.integer({ primaryKey: true }),
        lastIndex: primitives.integer(),
        compactedThroughIndex: primitives.integer(),
      },
    }),
    ...agentNodeProducerDbConfig.tables,
    nodeProducers: makeTable({
      name: 'nodeProducers',
      shape: {
        nodeId: primitives.text({ primaryKey: true }),
        lastPushIndex: primitives.integer(),
        lastCommandId: primitives.text({ nullable: true }),
        serviceVersion: primitives.integer(),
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
        id: primitives.text({ unique: true }),
        commandName: primitives.text(),
        parentCommandId: primitives.text({ nullable: true }),
        operationIndex: primitives.integer({ nullable: true }),
        payload: primitives.text({ nullable: true }),
        payloadFailure: primitives.json({
          schema: PublicFailureSchema,
          nullable: true,
        }),
        contractVersion: primitives.integer(),
        serviceVersion: primitives.integer(),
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
        serviceIndex: primitives.integer({ primaryKey: true }),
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
    recordedCommandAdmissions: makeTable({
      name: 'recordedCommandAdmissions',
      shape: {
        source: primitives.text(),
        sourceIndex: primitives.integer(),
        operationIndex: primitives.integer(),
        destinationIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'recorded_command_source_position',
          columns: ['source', 'sourceIndex', 'operationIndex'],
          unique: true,
        },
      ],
    }),
    commandOperationOutbox: makeTable({
      name: 'commandOperationOutbox',
      shape: {
        serviceVersion: primitives.integer(),
        serviceIndex: primitives.integer(),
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
          columns: ['serviceIndex', 'operationIndex'],
          unique: true,
        },
      ],
    }),
    externalInvocationProgress: makeTable({
      name: 'externalInvocationProgress',
      shape: {
        serviceVersion: primitives.integer({ primaryKey: true }),
        lastEnqueueIndex: primitives.integer(),
        acknowledgedEnqueueIndex: primitives.integer(),
      },
    }),
    pendingExternalOperations: makeTable({
      name: 'pendingExternalOperations',
      shape: {
        parentCommandId: primitives.id({ abbreviation: 'cmd' }),
        operationIndex: primitives.integer(),
        parentServiceIndex: primitives.integer(),
        serviceVersion: primitives.integer(),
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
        serviceVersion: primitives.integer(),
        enqueueIndex: primitives.integer(),
        parentCommandId: primitives.id({ abbreviation: 'cmd' }),
        operationIndex: primitives.integer(),
        externalContractName: primitives.text(),
        externalContractVersion: primitives.integer(),
        payload: primitives.json({ schema: Schema.Json }),
        parentServiceIndex: primitives.integer(),
      },
      indexes: [
        {
          name: 'external_invocation_enqueue_order',
          columns: ['serviceVersion', 'enqueueIndex'],
          unique: true,
        },
      ],
    }),
    replaySubscribers: makeTable({
      name: 'replaySubscribers',
      shape: {
        serviceVersion: primitives.integer({ primaryKey: true }),
        acknowledgedServiceIndex: primitives.integer(),
        initializationThroughIndex: primitives.integer(),
        pendingBranchFloor: primitives.integer({ nullable: true }),
        listed: primitives.boolean(),
      },
    }),
  },
});
