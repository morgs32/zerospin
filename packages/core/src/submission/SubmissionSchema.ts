import { PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { CommandOutcomeSchema } from '../contracts/CommandOutcomeSchema.ts';
import { StagingOutcomeSchema } from '../contracts/StagingOutcomeSchema.ts';

const position = Schema.Int.check(
  Schema.isBetween({
    minimum: 1,
    maximum: Number.MAX_SAFE_INTEGER,
  }),
);

export const SubmissionRequestSchema = Schema.Struct({
  beforePushIndex: Schema.optionalKey(position),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })),
});

const admissionRefusal = Schema.Struct({
  phase: Schema.Literal('admission'),
  _tag: Schema.Literal('Failure'),
  failure: PublicFailureSchema,
});

export const SubmissionSchema = Schema.Struct({
  pushIndex: position,
  id: Schema.NullOr(Schema.String),
  commandName: Schema.NonEmptyString,
  contractVersion: position,
  payload: Schema.Json,
  actorName: Schema.NonEmptyString,
  actorVersion: position,
  aggregateVersion: Schema.optionalKey(position),
  serviceVersion: Schema.optionalKey(position),
  sessionId: Schema.NullOr(Schema.String),
  sessionIndex: Schema.NullOr(position),
  aggregateIndex: Schema.optionalKey(Schema.NullOr(position)),
  serviceIndex: Schema.optionalKey(Schema.NullOr(position)),
  stagingOutcome: Schema.NullOr(StagingOutcomeSchema),
  outcome: Schema.NullOr(
    Schema.Union([CommandOutcomeSchema, admissionRefusal]),
  ),
});
