import { NodeRetentionSchema } from '@zerospin/core/Node/NodeCommandCoverage';
import {
  mapParseError,
  PublicFailureSchema,
  ZerospinErrorJsonSchema,
} from '@zerospin/error';
import * as Schema from 'effect/Schema';

const Index = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
);
const Rows = Schema.declare(Array.isArray);
const State = Schema.Struct({
  localAvailability: Schema.NonEmptyString,
  authentication: Schema.NonEmptyString,
  synchronization: Schema.NonEmptyString,
  blockedWork: Schema.Boolean,
  admissionBlocked: Schema.optionalKey(Schema.Boolean),
  admissionRejection: Schema.NullOr(
    Schema.Struct({
      sessionId: NodeRetentionSchema.fields.sessionId,
      sessionIndex: NodeRetentionSchema.fields.sessionIndex,
      commandName: Schema.NonEmptyString,
      failure: PublicFailureSchema,
    }),
  ),
  failure: Schema.NullOr(ZerospinErrorJsonSchema),
});
const identityFields = {
  apiUrl: Schema.String,
  publishableKey: Schema.String,
  systemName: Schema.String,
  sessionName: Schema.String,
  actorName: Schema.String,
  actorVersion: Index,
  definitionHash: Schema.String,
  claims: Schema.Record(Schema.String, Schema.Unknown),
};
const metadataFields = {
  nodeId: Schema.NonEmptyString,
  sessionKey: Schema.NonEmptyString,
  admittedThroughPushIndex: Index,
  dispositionChainHash: Schema.NullOr(
    Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  ),
  pushPaused: Schema.Boolean,
};

/** Check the envelope before publishing claims. The installer validates individual model rows. */
function makeEnvelopeValidator(props: {
  identity: Schema.ConstraintDecoder<unknown>;
  metadata: Schema.ConstraintDecoder<unknown>;
}) {
  const { identity, metadata } = props;
  const fields = {
    identity,
    metadata,
    state: State,
    generation: Index,
    nodeIndex: Index,
    pushIndex: Index,
    outcomeIndex: Index,
    // Each receiver decodes its domain's command evidence separately.
    commandCoverage: Schema.Unknown,
  };
  const decode = Schema.decodeUnknownEffect(
    Schema.Union([
      Schema.Struct({
        ...fields,
        _tag: Schema.Literal('Snapshot'),
        resources: Rows,
      }),
      Schema.Struct({
        ...fields,
        _tag: Schema.Literal('Delta'),
        afterNodeIndex: Index,
        delta: Schema.Struct({ upserted: Rows, deleted: Rows }),
      }),
    ]),
  );
  return (input: unknown) =>
    decode(input, { onExcessProperty: 'error' }).pipe(
      mapParseError({
        code: 'session-node-record-invalid',
        prefix: 'Invalid Node delivery envelope',
      }),
    );
}

export const validateAggregateNodeDeliveryEnvelope = makeEnvelopeValidator({
  identity: Schema.Struct({
    ...identityFields,
    aggregateId: Schema.NonEmptyString,
    aggregateName: Schema.String,
    aggregateVersion: Index,
  }),
  metadata: Schema.Struct({
    ...metadataFields,
    aggregateId: Schema.NonEmptyString,
    aggregateIndex: Schema.NullOr(Index),
  }),
});

export const validateServiceNodeDeliveryEnvelope = makeEnvelopeValidator({
  identity: Schema.Struct({
    ...identityFields,
    serviceName: Schema.String,
    serviceVersion: Index,
  }),
  metadata: Schema.Struct({
    ...metadataFields,
    serviceIndex: Schema.NullOr(Index),
  }),
});
