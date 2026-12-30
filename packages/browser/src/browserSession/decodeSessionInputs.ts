import type { IAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import type { IServiceSessionDefinition } from '@zerospin/core/serviceSession/types';
import { makeZerospinError } from '@zerospin/error';
import { makeShapeCodecs } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

const ResourcesSchema = Schema.optional(
  Schema.Record(
    Schema.String,
    Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
  ),
);

export type ILocalSessionResources = typeof ResourcesSchema.Type;

/** Local hosts capture decoded values before acquiring a replica. Only the definition supplies bindings. */
export function captureLocalAggregateInputs(
  definition: IAggregateSessionDefinition,
  input: unknown,
) {
  const { aggregateId, identity, resources } = structuredClone(
    Schema.decodeUnknownSync(
      Schema.Struct({
        aggregateId: Schema.NonEmptyString,
        identity: makeShapeCodecs(definition.identity).decodedSchema,
        resources: ResourcesSchema,
      }),
      { onExcessProperty: 'error' },
    )(input),
  );
  const claims = {
    aggregateId,
    identity,
    identityBindings: definition.identityBindings,
    projection: {},
  };
  if (!Schema.is(definition.claimsSchema)(claims)) {
    throw makeZerospinError('command-claims-invalid');
  }
  return { aggregateId, claims, resources };
}

export function captureLocalServiceInputs(
  definition: IServiceSessionDefinition,
  input: unknown,
) {
  const { identity, resources } = structuredClone(
    Schema.decodeUnknownSync(
      Schema.Struct({
        identity: makeShapeCodecs(definition.identity).decodedSchema,
        resources: ResourcesSchema,
      }),
      { onExcessProperty: 'error' },
    )(input),
  );
  return {
    claims: { identity, identityBindings: definition.identityBindings },
    resources,
  };
}
