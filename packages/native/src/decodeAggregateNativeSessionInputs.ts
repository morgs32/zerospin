import { AggregateNodeRequestSchema } from '@zerospin/browser/AggregateNode/aggregateNodeRequest';
import { makeAggregateSessionSpec } from '@zerospin/core/aggregateSession/make/makeAggregateSessionSpec';
import type { IAnyAggregateSessionDefinition } from '@zerospin/core/aggregateSession/types';
import { mapParseError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

export const AggregateNativeConfigurationSchema = Schema.Struct({
  apiUrl: Schema.String,
  publishableKey: Schema.String,
  aggregateId: Schema.NonEmptyString,
  localAccountId: Schema.NonEmptyString,
  identity: Schema.Record(Schema.String, Schema.Json),
  credentials: Schema.Record(Schema.String, Schema.Unknown),
});
export type IAggregateNativeConfiguration =
  typeof AggregateNativeConfigurationSchema.Type;

/** Validate and retain one exact identity before acquiring either native file. */
export function decodeAggregateNativeSessionInputs(props: {
  sessionDefinition: IAnyAggregateSessionDefinition;
  configuration: IAggregateNativeConfiguration;
}) {
  const { sessionDefinition, configuration: inputConfiguration } = props;
  const invalid = mapParseError({
    code: 'session-identity-binding-invalid',
    prefix: 'Invalid Native Session identity',
  });
  const configuration = Schema.decodeUnknownEffect(
    AggregateNativeConfigurationSchema,
  )(structuredClone(inputConfiguration), { onExcessProperty: 'error' }).pipe(
    invalid,
    Effect.runSync,
  );
  const claims = {
    aggregateId: configuration.aggregateId,
    identity: configuration.identity,
    identityBindings: sessionDefinition.identityBindings,
    projection: {},
  };
  Schema.decodeUnknownEffect(sessionDefinition.claimsSchema)(claims, {
    onExcessProperty: 'error',
  }).pipe(invalid, Effect.runSync);
  const request = Schema.decodeUnknownEffect(AggregateNodeRequestSchema)({
    apiUrl: configuration.apiUrl,
    localAccountId: configuration.localAccountId,
    publishableKey: configuration.publishableKey,
    systemName: sessionDefinition.systemName,
    aggregateName: sessionDefinition.aggregateName,
    aggregateVersion: sessionDefinition.aggregateVersion,
    sessionName: sessionDefinition.sessionName,
    lock: makeAggregateSessionSpec(sessionDefinition).aggregateSessionLock,
  }).pipe(invalid, Effect.runSync);
  return { configuration, claims, request };
}
