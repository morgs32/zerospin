/* oxlint-disable typescript/no-explicit-any -- Effect Schema encoded types are invariant. */
import { PublicFailureSchema } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import * as Tuple from 'effect/Tuple';

import { ActorAccessSchema } from '../actor/ActorAccessSchema.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';
import { SelectionPositionSchema } from '../models/selectionInput.ts';

import { CommandOutcomeSchema } from './CommandOutcomeSchema.ts';
import type {
  IAggregateCommand,
  IAggregateSessionSubmissionInput,
  IEncodedCommand,
  IServiceCommand,
} from './types.ts';

const positiveIndexSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
);
const commandFields = {
  id: makeAbbreviationIdSchema('cmd'),
  commandName: Schema.String,
  payload: Schema.Unknown,
  contractVersion: VersionSchema,
};
const aggregateFields = {
  aggregateId: Schema.String,
  aggregateName: Schema.String,
  aggregateVersion: VersionSchema,
};
const serviceFields = {
  serviceName: Schema.String,
  serviceVersion: VersionSchema,
};

export const ExternalOperationPositionSchema = Schema.Struct({
  parentCommandId: makeAbbreviationIdSchema('cmd'),
  operationIndex: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type IExternalOperationPosition =
  typeof ExternalOperationPositionSchema.Type;

const authenticatedName = Schema.NonEmptyString.check(
  Schema.makeFilter(name => name !== 'system'),
);
const authenticatedActor = {
  ...commandFields,
  kind: Schema.Literal('actor'),
  actorName: authenticatedName,
  actorVersion: VersionSchema,
};
// A Chain persists the encoded facts as JSON. Reject a lossy encoding before
// it can occupy a producer position that the addressed release cannot execute.
const encodedFacts = Schema.Record(Schema.String, Schema.Unknown).check(
  Schema.makeFilter(Schema.is(Schema.JsonObject)),
);
export const ActorCommandSchema = Schema.Struct({
  ...authenticatedActor,
  origin: Schema.Literal('session'),
  claims: encodedFacts,
  nodeId: Schema.NonEmptyString,
  sessionName: Schema.NonEmptyString,
  sessionId: makeAbbreviationIdSchema('sesn'),
  sessionIndex: positiveIndexSchema,
  pushIndex: positiveIndexSchema,
});
export const ActorFactsSchema = Schema.Struct({
  identity: encodedFacts,
  claims: encodedFacts,
  expiresAt: Schema.optionalKey(Schema.Finite),
});
const DirectActorCommandSchema = Schema.Struct({
  ...authenticatedActor,
  origin: Schema.Literal('direct'),
  claims: ActorFactsSchema,
});
const systemActor = {
  ...commandFields,
  kind: Schema.Literal('actor'),
  actorName: Schema.Literal('system'),
  actorVersion: VersionSchema,
};
const TrustedCommandSchema = Schema.Struct({
  ...systemActor,
  origin: Schema.Literal('system'),
});
const operationPosition = {
  sourceIndex: positiveIndexSchema,
  operationIndex: ExternalOperationPositionSchema.fields.operationIndex,
};
const RecordedDestinationSchema = Schema.Struct({
  ...systemActor,
  origin: Schema.Literal('recorded'),
  source: Schema.NonEmptyString,
  ...operationPosition,
});
const SelectionCommandSchema = Schema.Struct({
  ...systemActor,
  origin: Schema.Literal('selection'),
  sourceIndex: SelectionPositionSchema,
});
export const AgentCommandSchema = Schema.Struct({
  ...commandFields,
  kind: Schema.Literal('agent'),
  agentName: Schema.NonEmptyString,
  agentVersion: VersionSchema,
  pushIndex: positiveIndexSchema,
});
export const continuationFields = {
  kind: Schema.Literal('continuation'),
  branch: Schema.Literals(['onSuccess', 'onFailure']),
};
export const OperationDeclarationSchema = Schema.Struct({
  commandName: Schema.NonEmptyString,
  extension: Schema.optionalKey(Schema.Literal(true)),
  operationKey: Schema.NonEmptyString,
});
const CommandContinuationSchema = Schema.Struct({
  ...commandFields,
  ...continuationFields,
  origin: Schema.Literal('command'),
  declaration: OperationDeclarationSchema,
  ...operationPosition,
});
const ExternalContinuationSchema = Schema.Struct({
  ...commandFields,
  ...continuationFields,
  origin: Schema.Literal('external'),
  externalOrigin: ExternalOperationPositionSchema,
});

/** The Chain assigns canonical IDs and stamps the origin from the admitting path. */
export const CommandSchema = Schema.Union([
  ActorCommandSchema,
  DirectActorCommandSchema,
  TrustedCommandSchema,
  RecordedDestinationSchema,
  SelectionCommandSchema,
  AgentCommandSchema,
  CommandContinuationSchema,
  ExternalContinuationSchema,
]);
const encoded = { payload: Schema.String };
const submitted = Struct.omit({ ...commandFields, ...encoded }, ['id']);

const credentialCommand = {
  ...Struct.omit(authenticatedActor, ['id']),
  ...encoded,
  credentials: Schema.Unknown,
};

export const CredentialAggregateCommandSchema = Schema.Struct({
  ...credentialCommand,
  ...aggregateFields,
});

export const CredentialServiceCommandSchema = Schema.Struct({
  ...credentialCommand,
  ...serviceFields,
});

export const UnknownAggregateCommandSchema = CommandSchema.mapMembers(
  Tuple.map(Schema.fieldsAssign(aggregateFields)),
) satisfies Schema.Codec<IAggregateCommand, any>;
export const DecodedAggregateCommandSchema = UnknownAggregateCommandSchema;
export const EncodedAggregateCommandSchema =
  UnknownAggregateCommandSchema.mapMembers(
    Tuple.map(Schema.fieldsAssign(encoded)),
  ) satisfies Schema.Codec<IEncodedCommand<IAggregateCommand>, any>;
export const EncodedActorAggregateCommandSchema = Schema.Struct({
  ...Struct.omit(ActorCommandSchema.fields, ['origin']),
  ...aggregateFields,
  ...encoded,
});
export const EncodedAgentAggregateCommandSchema = Schema.Struct({
  ...AgentCommandSchema.fields,
  ...aggregateFields,
  ...encoded,
});
export const AgentAggregateSubmissionSchema = Schema.Struct(
  Struct.omit(EncodedAgentAggregateCommandSchema.fields, ['id', 'pushIndex']),
);
export const DirectSystemAggregateCommandSchema = Schema.Struct({
  ...Struct.omit(TrustedCommandSchema.fields, ['id']),
  ...aggregateFields,
  ...encoded,
});
export const DirectAggregateCommandSchema = Schema.Union([
  DirectSystemAggregateCommandSchema,
  Schema.Struct({
    ...Struct.omit(DirectActorCommandSchema.fields, ['id']),
    ...aggregateFields,
    ...encoded,
  }),
]);
export const RecordedAggregateInputSchema = Schema.Struct({
  ...submitted,
  ...aggregateFields,
});
export const RecordedAggregateAdmissionSchema = Schema.Struct({
  ...Struct.omit(RecordedDestinationSchema.fields, ['id']),
  ...aggregateFields,
  ...encoded,
});
/** Only a failed continuation mapper may leave the retained payload absent. */
export const RetainedAggregateCommandSchema = Schema.Union([
  ...EncodedAggregateCommandSchema.members,
  Schema.Struct({
    ...CommandContinuationSchema.fields,
    ...aggregateFields,
    payload: Schema.Null,
  }),
  Schema.Struct({
    ...ExternalContinuationSchema.fields,
    ...aggregateFields,
    payload: Schema.Null,
  }),
]);

export const UnknownServiceCommandSchema = CommandSchema.mapMembers(
  Tuple.map(Schema.fieldsAssign(serviceFields)),
) satisfies Schema.Codec<IServiceCommand, any>;
export const DecodedServiceCommandSchema = UnknownServiceCommandSchema;
export const EncodedServiceCommandSchema =
  UnknownServiceCommandSchema.mapMembers(
    Tuple.map(Schema.fieldsAssign(encoded)),
  ) satisfies Schema.Codec<IEncodedCommand<IServiceCommand>, any>;
export const EncodedActorServiceCommandSchema = Schema.Struct({
  ...Struct.omit(ActorCommandSchema.fields, ['origin']),
  ...serviceFields,
  ...encoded,
});
export const EncodedAgentServiceCommandSchema = Schema.Struct({
  ...AgentCommandSchema.fields,
  ...serviceFields,
  ...encoded,
});
export const AgentServiceSubmissionSchema = Schema.Struct(
  Struct.omit(EncodedAgentServiceCommandSchema.fields, ['id', 'pushIndex']),
);
export const DirectSystemServiceCommandSchema = Schema.Struct({
  ...Struct.omit(TrustedCommandSchema.fields, ['id']),
  ...serviceFields,
  ...encoded,
});
export const DirectServiceCommandSchema = Schema.Union([
  DirectSystemServiceCommandSchema,
  Schema.Struct({
    ...Struct.omit(DirectActorCommandSchema.fields, ['id']),
    ...serviceFields,
    ...encoded,
  }),
]);
export const RecordedServiceInputSchema = Schema.Struct({
  ...submitted,
  ...serviceFields,
});
export const RecordedServiceAdmissionSchema = Schema.Struct({
  ...Struct.omit(RecordedDestinationSchema.fields, ['id']),
  ...serviceFields,
  ...encoded,
});
/** Only a failed continuation mapper may leave the retained payload absent. */
export const RetainedServiceCommandSchema = Schema.Union([
  ...EncodedServiceCommandSchema.members,
  Schema.Struct({
    ...CommandContinuationSchema.fields,
    ...serviceFields,
    payload: Schema.Null,
  }),
  Schema.Struct({
    ...ExternalContinuationSchema.fields,
    ...serviceFields,
    payload: Schema.Null,
  }),
]);
/** Session drafts precede Node allocation and are not submitted Actor commands. */
export const EncodedAggregateSessionSubmissionSchema = Schema.Struct(
  Struct.omit(EncodedActorAggregateCommandSchema.fields, [
    'id',
    'nodeId',
    'pushIndex',
    'sessionIndex',
  ]),
) satisfies Schema.Codec<
  IEncodedCommand<IAggregateSessionSubmissionInput>,
  any
>;

/** Service session commands before the Node assigns identity and position. */
export const ServiceSessionSubmissionSchema = Schema.Struct(
  Struct.omit({ ...ActorCommandSchema.fields, ...serviceFields }, [
    'origin',
    'id',
    'nodeId',
    'pushIndex',
    'sessionId',
    'sessionIndex',
    'serviceVersion',
  ]),
);

const LowercaseSha256Schema = Schema.String.check(
  Schema.isPattern(/^[a-f0-9]{64}$/u),
);
const admittedResults = {
  actorAccess: Schema.optionalKey(ActorAccessSchema),
  payloadFailure: Schema.optionalKey(PublicFailureSchema),
  outcome: Schema.NullOr(CommandOutcomeSchema),
};
export const AdmittedServiceCommandSchema =
  RetainedServiceCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        ...admittedResults,
        serviceIndex: positiveIndexSchema,
      }),
    ),
  );
export const AdmittedAggregateCommandSchema =
  RetainedAggregateCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        ...admittedResults,
        aggregateIndex: positiveIndexSchema,
      }),
    ),
  );
const disposition = {
  dispositionChainHash: Schema.NullOr(LowercaseSha256Schema),
};
export const ServiceChainedCommandSchema =
  AdmittedServiceCommandSchema.mapMembers(
    Tuple.map(Schema.fieldsAssign(disposition)),
  );
export const AggregateChainedCommandSchema =
  AdmittedAggregateCommandSchema.mapMembers(
    Tuple.map(Schema.fieldsAssign(disposition)),
  );

/** Nodes supply producer coordinates. Only the Chain can label the admitted origin. */
export const AggregateNodePushSchema = Schema.Struct(
  Struct.omit(EncodedActorAggregateCommandSchema.fields, ['id']),
);
export const ServiceNodePushSchema = Schema.Struct(
  Struct.omit(EncodedActorServiceCommandSchema.fields, ['id']),
);
