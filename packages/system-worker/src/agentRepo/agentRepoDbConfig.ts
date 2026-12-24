import { makeDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeTable, primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import {
  AggregateAgentProjectionKeySchema,
  ServiceAgentProjectionKeySchema,
} from '../agentSubscriptions/agentSubscriptions.js';

import { AgentMaterializedTablesSchema } from './agentMaterializedTables.js';

const inputFailureFields = {
  commandName: Schema.NonEmptyString,
  resourceId: Schema.NonEmptyString,
  message: Schema.String,
};
const AgentInputFailureSchema = Schema.Union([
  Schema.Struct({
    ...AggregateAgentProjectionKeySchema.fields,
    aggregateIndex: Schema.Int,
    ...inputFailureFields,
  }),
  Schema.Struct({
    ...ServiceAgentProjectionKeySchema.fields,
    serviceIndex: Schema.Int,
    ...inputFailureFields,
  }),
]);

// Invalid names and unreadable payloads must not prevent the halt from committing.
const admissionFailureFields = {
  commandName: Schema.String,
  resourceId: Schema.NullOr(Schema.NonEmptyString),
  pushIndex: Schema.Int,
  code: Schema.NonEmptyString,
  message: Schema.String,
};
const AgentAdmissionFailureSchema = Schema.Union([
  Schema.Struct({
    ...AggregateAgentProjectionKeySchema.fields,
    ...admissionFailureFields,
  }),
  Schema.Struct({
    ...ServiceAgentProjectionKeySchema.fields,
    ...admissionFailureFields,
  }),
]);

export type IAgentAdmissionFailure = typeof AgentAdmissionFailureSchema.Type;
export type IAgentInputFailure = typeof AgentInputFailureSchema.Type;

/** Fixed initialization and producer bookkeeping shared by both Agent execution Repos. */
export const agentRepoDbConfig = makeDbConfig({
  tables: {
    initializationState: makeTable({
      name: 'initializationState',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        agentVersion: primitives.integer(),
        importAttempt: primitives.integer(),
        binding: primitives.json({ schema: Schema.Json }),
        status: primitives.enum({
          values: [
            'initializing',
            'enrolling',
            'activating',
            'ready',
            'initializationFailed',
            'stopped',
          ],
        }),
        error: primitives.text({ nullable: true }),
        inputFailure: primitives.json({
          schema: AgentInputFailureSchema,
          nullable: true,
        }),
        admissionFailure: primitives.json({
          schema: AgentAdmissionFailureSchema,
          nullable: true,
        }),
        retirementPending: primitives.boolean(),
        materializedTables: primitives.json({
          schema: AgentMaterializedTablesSchema,
        }),
      },
    }),
    importCursor: makeTable({
      name: 'importCursor',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        lastIndex: primitives.integer(),
        modelName: primitives.text(),
        resourceId: primitives.text(),
      },
    }),
    importResources: makeTable({
      name: 'importResources',
      shape: {
        modelName: primitives.text(),
        resourceId: primitives.text(),
        fields: primitives.text(),
      },
      indexes: [
        {
          name: 'import_resource_identity',
          columns: ['modelName', 'resourceId'],
          unique: true,
        },
      ],
    }),
    producerPosition: makeTable({
      name: 'producerPosition',
      shape: {
        singletonId: primitives.integer({ primaryKey: true }),
        lastPushIndex: primitives.integer(),
      },
    }),
  },
});
