import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import * as Schema from 'effect/Schema';

const admission = {
  issuedNodeId: Schema.NullOr(Schema.NonEmptyString),
  serviceName: Schema.NonEmptyString,
  serviceVersion: VersionSchema,
  actorName: Schema.NonEmptyString,
  actorVersion: VersionSchema,
  claims: ActorFactsSchema,
  sessionName: Schema.NonEmptyString,
};
export const ServiceConnectionStateSchema = Schema.Union([
  Schema.Struct({ ...admission, phase: Schema.Literal('initializing') }),
  Schema.Struct({ ...admission, phase: Schema.Literal('awaiting-resume') }),
  Schema.Struct({
    ...admission,
    phase: Schema.Literal('replaying'),
    nodeId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    ...admission,
    phase: Schema.Literal('live'),
    nodeId: Schema.NonEmptyString,
    admissionPushIndex: Schema.NullOr(
      Schema.Int.check(Schema.isGreaterThan(0)),
    ),
  }),
]);
export type IServiceConnectionState = typeof ServiceConnectionStateSchema.Type;
