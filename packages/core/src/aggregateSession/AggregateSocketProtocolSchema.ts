import { PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import {
  AggregateHistoryEntrySchema,
  HistorySubscriptionSchema,
} from '../commandHistory/CommandHistorySchema.ts';
import { AggregateNodePushSchema } from '../contracts/CommandSchema.ts';
import { ActorSocketReadinessSchema } from '../Node/ActorSocketReadinessSchema.ts';
import { NodePushAdmissionSchema } from '../Node/NodePushAdmissionSchema.ts';

import { AggregateExposedCommandSchema } from './AggregateActorCommandSchema/AggregateActorCommandSchema.ts';
import { AggregatePushResolutionSchema } from './AggregatePushResolutionSchema.ts';
import {
  AggregateCheckpointSchema,
  AggregateCheckpointViewSchema,
  AggregateResourcePageSchema,
  AggregateResourceRangeSchema,
  AggregateResourceRequestSchema,
} from './AggregateResourceChangesSchema.ts';

const nonNegativeIndex = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
);
const positiveIndex = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);
const dispositionChainHash = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);

const AggregateNodeSocketInput = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('resume'),
    nodeId: Schema.NonEmptyString,
    outcomeIndex: nonNegativeIndex,
    aggregateIndex: nonNegativeIndex,
    dispositionChainHash,
  }),
  Schema.Struct({
    type: Schema.Literal('pushAggregateCommand'),
    command: AggregateNodePushSchema,
  }),
]);

export const AggregateRepoSocketClientMessageSchema = Schema.Union([
  ...AggregateNodeSocketInput.members,
  Schema.Struct({
    type: Schema.Literal('readResourceChanges'),
    request: AggregateResourceRequestSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('readPushResolutions'),
    afterPushIndex: nonNegativeIndex,
    through: nonNegativeIndex,
  }),
  Schema.Struct({
    type: Schema.Literal('follow'),
    checkpoint: AggregateCheckpointSchema,
    view: AggregateCheckpointViewSchema,
    outcomeIndex: nonNegativeIndex,
  }),
]);

export const AggregateLegacySocketClientMessageSchema = Schema.Union([
  ...AggregateNodeSocketInput.members,
  ...HistorySubscriptionSchema.members,
]);

const AggregateNodeSocketOutput = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('aggregateCommandAdmission'),
    admission: NodePushAdmissionSchema,
    pushIndex: positiveIndex,
  }),
  Schema.Struct({
    type: Schema.Literal('aggregateCommandAdmissionFailed'),
    pushIndex: positiveIndex,
    failure: PublicFailureSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('state-required'),
    reason: Schema.Literals([
      'node-identity-mismatch',
      'node-producer-not-registered',
      'connection-state-invalid',
      'server-failure',
    ]),
  }),
  ...ActorSocketReadinessSchema.members,
]);

/** Resource progress and the private outcome prefix remain independent. */
export const AggregateSocketServerMessageSchema = Schema.Union([
  ...AggregateNodeSocketOutput.members,
  Schema.Struct({
    type: Schema.Literal('resourcePage'),
    page: AggregateResourcePageSchema,
  }),
  Schema.Struct({
    type: Schema.Literal('pushResolutions'),
    resolutions: Schema.Array(AggregatePushResolutionSchema),
    through: nonNegativeIndex,
    hasMore: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal('livePatch'),
    ...AggregateResourceRangeSchema.fields,
    view: AggregateCheckpointViewSchema,
    resolutions: Schema.Array(AggregatePushResolutionSchema),
  }).check(
    Schema.makeFilter(
      range => range.through.aggregateIndex > range.from.aggregateIndex,
    ),
  ),
  Schema.Struct({ type: Schema.Literal('recovery-required') }),
  Schema.Struct({ type: Schema.Literal('following') }),
]);

export const AggregateLegacySocketServerMessageSchema = Schema.Union([
  ...AggregateNodeSocketOutput.members,
  Schema.Struct({
    type: Schema.Literal('historyCommand'),
    command: AggregateHistoryEntrySchema,
  }),
  Schema.Struct({
    type: Schema.Literal('commands'),
    commands: Schema.Array(AggregateExposedCommandSchema),
  }),
  Schema.Struct({
    type: Schema.Literal('replay-complete'),
    aggregateIndex: nonNegativeIndex,
    dispositionChainHash,
    outcomeIndex: nonNegativeIndex,
  }),
  Schema.Struct({
    type: Schema.Literal('state-required'),
    reason: Schema.Literal('checkpoint-conflict'),
    requested: Schema.Struct({
      aggregateIndex: nonNegativeIndex,
      dispositionChainHash,
    }),
    retainedDispositionChainHash: Schema.NullOr(dispositionChainHash),
    current: Schema.Struct({
      aggregateIndex: nonNegativeIndex,
      dispositionChainHash,
    }),
  }),
]);

export type IAggregateSocketServerMessage =
  typeof AggregateSocketServerMessageSchema.Type;
