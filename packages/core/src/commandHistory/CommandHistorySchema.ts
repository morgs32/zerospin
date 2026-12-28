import { PublicFailureSchema } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { VersionSchema } from '../declaration/VersionSchema.ts';

const position = Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0));
export const HistorySubscriptionSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('subscribeHistory'),
    afterActorCommandIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({ type: Schema.Literal('unsubscribeHistory') }),
]);
export type IHistorySubscription = typeof HistorySubscriptionSchema.Type;

export const HistoryRequestSchema = Schema.Struct({
  limit: Schema.Number.check(
    Schema.isInt(),
    Schema.isBetween({ minimum: 1, maximum: 100 }),
  ),
  beforeActorCommandIndex: Schema.optionalKey(position),
});

export const HistoryExecutionOutcomeSchema = Schema.Union([
  Schema.Struct({
    phase: Schema.Literal('execution'),
    _tag: Schema.Literal('Success'),
    success: Schema.Json,
    finalizedAt: Schema.DateFromString,
  }),
  Schema.Struct({
    phase: Schema.Literal('execution'),
    _tag: Schema.Literal('Failure'),
    failure: PublicFailureSchema,
    finalizedAt: Schema.DateFromString,
  }),
]);

// The authenticated destination owns identity. Never publish policy claims,
// credential facts, Node coordinates or recorded operations with a command.
const command = {
  id: makeAbbreviationIdSchema('cmd'),
  commandName: Schema.NonEmptyString,
  contractVersion: VersionSchema,
  payload: Schema.Json,
  actorName: Schema.NonEmptyString,
  actorVersion: VersionSchema,
  sessionId: Schema.NullOr(makeAbbreviationIdSchema('sesn')),
  sessionIndex: Schema.NullOr(position),
  outcome: HistoryExecutionOutcomeSchema,
};
const aggregate = {
  ...command,
  aggregateIndex: position,
  aggregateVersion: VersionSchema,
};
const service = {
  ...command,
  serviceIndex: position,
  serviceVersion: VersionSchema,
};
const validSubmission = Schema.makeFilter(
  (row: {
    readonly sessionId: string | null;
    readonly sessionIndex: number | null;
  }) =>
    (row.sessionId === null) === (row.sessionIndex === null) ||
    'Incomplete Session command identity',
);

export const AggregateHistoryCommandSchema =
  Schema.Struct(aggregate).check(validSubmission);
export const ServiceHistoryCommandSchema =
  Schema.Struct(service).check(validSubmission);
export const AggregateHistoryEntrySchema = Schema.Struct({
  ...aggregate,
  actorCommandIndex: position,
}).check(validSubmission);
export const ServiceHistoryEntrySchema = Schema.Struct({
  ...service,
  actorCommandIndex: position,
}).check(validSubmission);
export const AggregateHistoryPageSchema = Schema.Struct({
  commands: Schema.Array(AggregateHistoryEntrySchema),
  hasOlder: Schema.Boolean,
});
export const ServiceHistoryPageSchema = Schema.Struct({
  commands: Schema.Array(ServiceHistoryEntrySchema),
  hasOlder: Schema.Boolean,
});

export type IAggregateHistoryCommand =
  typeof AggregateHistoryCommandSchema.Type;
export type IServiceHistoryCommand = typeof ServiceHistoryCommandSchema.Type;
export type IAggregateHistoryEntry = typeof AggregateHistoryEntrySchema.Type;
export type IServiceHistoryEntry = typeof ServiceHistoryEntrySchema.Type;
export type IHistoryRequest = typeof HistoryRequestSchema.Type;
