import { AggregateSessionLockSchema } from '@zerospin/core/aggregateSession/AggregateSessionLockSchema';
import { SessionIdentityClaimsSchema } from '@zerospin/core/aggregateSession/sessionIdentityBindings';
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
export const AggregateSessionClaimsSchema = Schema.Union([
  Schema.StructWithRest(aggregateActorClaimsSchema, [
    Schema.Record(Schema.String, Schema.Unknown),
  ]),
  SessionIdentityClaimsSchema,
]);

export const ServiceSessionClaimsSchema = Schema.Struct({
  identity: Schema.StructWithRest(serviceActorClaimsSchema, [
    Schema.Record(Schema.String, Schema.Unknown),
  ]),
  claims: Schema.Record(Schema.String, Schema.Unknown),
  expiresAt: Schema.optionalKey(Schema.Finite),
});

/** One retained admission tuple selects exactly one physical session owner. */
export const SessionAdmissionSchema = Schema.Union([
  Schema.Struct({
    ...aggregateFields,
    kind: Schema.Literal('aggregateActor'),
    nodeId: Schema.NullOr(Schema.NonEmptyString),
    claims: AggregateSessionClaimsSchema,
    aggregateSessionLock: aggregateActorSessionLockSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal('serviceActor'),
    nodeId: Schema.NullOr(Schema.NonEmptyString),
    serviceName: Schema.NonEmptyString,
    serviceVersion: VersionSchema,
    claims: ServiceSessionClaimsSchema,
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
