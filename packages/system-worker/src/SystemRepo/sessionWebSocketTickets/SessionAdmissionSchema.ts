import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { VersionSchema } from '@zerospin/core/declaration/VersionSchema';
import {
  aggregateActorClaimsSchema,
  serviceActorClaimsSchema,
} from '@zerospin/core/identity/actorClaimsSchema';
import { ServiceSessionLockSchema } from '@zerospin/core/serviceSession/ServiceSessionLockSchema';
import * as Schema from 'effect/Schema';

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
    grantId: Schema.optionalKey(Schema.NonEmptyString),
    nodeId: Schema.NullOr(Schema.NonEmptyString),
    claims: Schema.StructWithRest(aggregateActorClaimsSchema, [
      Schema.Record(Schema.String, Schema.Unknown),
    ]),
    aggregateSessionLock: aggregateActorSessionLockSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal('serviceActor'),
    nodeId: Schema.NullOr(Schema.NonEmptyString),
    serviceName: Schema.NonEmptyString,
    serviceVersion: VersionSchema,
    claims: Schema.StructWithRest(serviceActorClaimsSchema, [
      Schema.Record(Schema.String, Schema.Unknown),
    ]),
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
