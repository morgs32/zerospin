import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { AggregateActorFactsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
import { ActorFactsSchema } from '@zerospin/core/contracts/CommandSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import { ServiceSessionLockSchema } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import * as Schema from 'effect/Schema';

import { ProjectionValues } from '../../projection/actorProjection.js';

const aggregateFields = {
  aggregateId: Schema.NonEmptyString,
  aggregateName: Schema.NonEmptyString,
  aggregateVersion: VersionSchema,
};
const aggregateActorSessionLockSchema = Schema.Struct({
  ...AggregateSessionLockSchema.fields,
  sessionName: Schema.NonEmptyString,
  origin: Schema.Struct({
    ...AggregateSessionLockSchema.fields.origin.fields,
    actorName: Schema.NonEmptyString,
  }),
});
/** One retained admission tuple selects exactly one physical session owner. */
export const SessionAdmissionSchema = Schema.Union([
  Schema.Struct({
    ...aggregateFields,
    kind: Schema.Literal('aggregateActor'),
    nodeId: Schema.NullOr(Schema.NonEmptyString),
    claims: AggregateActorFactsSchema,
    aggregateSessionLock: aggregateActorSessionLockSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal('serviceActor'),
    nodeId: Schema.NullOr(Schema.NonEmptyString),
    serviceName: Schema.NonEmptyString,
    serviceVersion: VersionSchema,
    claims: ActorFactsSchema,
    projection: ProjectionValues,
    serviceSessionLock: Schema.Struct({
      ...ServiceSessionLockSchema.fields,
      sessionName: Schema.NonEmptyString,
      actorName: Schema.NonEmptyString,
      actorVersion: VersionSchema,
    }),
  }),
]);

export type ISessionAdmission = typeof SessionAdmissionSchema.Type;
export type ISessionFamily = 'aggregate' | 'service';
export const sessionAdmissionFamily = (
  admission: ISessionAdmission,
): ISessionFamily =>
  admission.kind === 'serviceActor' ? 'service' : 'aggregate';
