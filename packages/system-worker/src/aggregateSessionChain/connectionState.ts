import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

const admission = {
  issuedNodeId: Schema.NullOr(Schema.NonEmptyString),
  aggregateId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
  sessionName: Schema.NonEmptyString,
};
const actorAdmission = {
  ...admission,
  grantId: Schema.optionalKey(Schema.NonEmptyString),
  claims: Schema.Record(Schema.String, Schema.Unknown),
};

/** Only a resumed live connection can own a pending command admission. */
export const AggregateActorSessionConnectionStateSchema = Schema.Union([
  Schema.Struct({ ...actorAdmission, phase: Schema.Literal('initializing') }),
  Schema.Struct({
    ...actorAdmission,
    phase: Schema.Literal('awaiting-resume'),
  }),
  Schema.Struct({
    ...actorAdmission,
    phase: Schema.Literal('replaying'),
    nodeId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    ...actorAdmission,
    phase: Schema.Literal('live'),
    nodeId: Schema.NonEmptyString,
    deliveredThrough: Schema.optionalKey(Schema.Int),
    admissionPushIndex: Schema.NullOr(
      Schema.Int.check(Schema.isGreaterThan(0)),
    ),
  }),
]);
export type IAggregateSessionConnectionState =
  typeof AggregateActorSessionConnectionStateSchema.Type;
