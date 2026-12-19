import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

const actorAdmission = {
  issuedNodeId: Schema.NullOr(Schema.NonEmptyString),
  aggregateId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
  sessionName: Schema.NonEmptyString,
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
    deliveredThrough: Schema.Int,
    admissionPushIndex: Schema.NullOr(
      Schema.Int.check(Schema.isGreaterThan(0)),
    ),
  }),
]);
export type IAggregateSessionConnectionState =
  typeof AggregateActorSessionConnectionStateSchema.Type;

/** Delivery and admission progress may change independently on the same socket. */
export function sameActorAttachment(
  before: IAggregateSessionConnectionState,
  current: IAggregateSessionConnectionState | null,
) {
  return (
    current !== null &&
    before.aggregateId === current.aggregateId &&
    before.aggregateName === current.aggregateName &&
    before.aggregateVersion === current.aggregateVersion &&
    before.issuedNodeId === current.issuedNodeId &&
    before.sessionName === current.sessionName &&
    before.claims === current.claims &&
    (!('nodeId' in before) ||
      ('nodeId' in current && before.nodeId === current.nodeId))
  );
}
