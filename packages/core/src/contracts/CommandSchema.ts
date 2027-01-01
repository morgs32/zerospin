/* oxlint-disable typescript/no-explicit-any -- Effect Schema encoded types are invariant. */
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import * as Struct from 'effect/Struct';
import * as Tuple from 'effect/Tuple';

import { ActorAccessSchema } from '../actor/ActorAccessSchema.ts';
import { VersionSchema } from '../declaration/VersionSchema.ts';

import { CommandOutcomeSchema } from './CommandOutcomeSchema.ts';
import {
  AdmittedAggregateSubscriptionCommandSchema,
  AdmittedServiceSubscriptionCommandSchema,
} from './subscriptionCommand.ts';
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
const InitializationCommandSchema = Schema.Struct({
  ...authenticatedActor,
  origin: Schema.Literal('initialization'),
  claims: ActorFactsSchema,
});
const TrustedCommandSchema = Schema.Struct({
  ...commandFields,
  origin: Schema.Literal('direct'),
});
const operationPosition = {
  sourceIndex: positiveIndexSchema,
  operationIndex: ExternalOperationPositionSchema.fields.operationIndex,
};
const RecordedDestinationSchema = Schema.Struct({
  ...commandFields,
  origin: Schema.Literal('operation'),
  source: Schema.NonEmptyString,
  ...operationPosition,
});
export const AgentCommandSchema = Schema.Struct({
  ...commandFields,
  origin: Schema.Literal('scheduled'),
  agentName: Schema.NonEmptyString,
  agentVersion: VersionSchema,
  pushIndex: positiveIndexSchema,
});
export const CommandScheduleSchema = Schema.Struct({
  key: Schema.NonEmptyString,
  sourceIndex: positiveIndexSchema,
});
export const ScheduledOwnerCommandSchema = Schema.Struct({
  ...commandFields,
  origin: Schema.Literal('scheduled'),
  schedule: CommandScheduleSchema,
});
export const OperationDeclarationSchema = Schema.Struct({
  commandName: Schema.NonEmptyString,
  extension: Schema.optionalKey(Schema.Literal(true)),
  operationKey: Schema.NonEmptyString,
});
const continuationFields = {
  ...commandFields,
  origin: Schema.Literal('continuation'),
  ...operationPosition,
};
const CommandContinuationSchema = Schema.Struct({
  ...continuationFields,
  declaration: OperationDeclarationSchema,
});
const ExternalContinuationSchema = Schema.Struct(continuationFields);

/** The Chain assigns canonical IDs and stamps the origin from the admitting path. */
export const CommandSchema = Schema.Union([
  ActorCommandSchema,
  DirectActorCommandSchema,
  InitializationCommandSchema,
  TrustedCommandSchema,
  RecordedDestinationSchema,
  AgentCommandSchema,
  ScheduledOwnerCommandSchema,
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
  Struct.omit(EncodedAgentAggregateCommandSchema.fields, [
    'id',
    'origin',
    'pushIndex',
  ]),
);
export const ScheduledAggregateAdmissionSchema = Schema.Struct({
  ...Struct.omit(ScheduledOwnerCommandSchema.fields, ['id']),
  ...aggregateFields,
  ...encoded,
  hook: Schema.String.check(Schema.isPattern(/^(?:owner|actor:.+)$/u)),
});
export const ScheduledServiceAdmissionSchema = Schema.Struct({
  ...Struct.omit(ScheduledOwnerCommandSchema.fields, ['id']),
  ...serviceFields,
  ...encoded,
  hook: Schema.String.check(Schema.isPattern(/^(?:owner|actor:.+)$/u)),
});
export const AggregateInitializationInputSchema = Schema.Struct({
  ...Struct.omit(InitializationCommandSchema.fields, ['id']),
  ...aggregateFields,
  ...encoded,
});
export const DirectSystemAggregateCommandSchema = Schema.Struct({
  ...Struct.omit(TrustedCommandSchema.fields, ['id']),
  ...aggregateFields,
  ...encoded,
});
export const DirectAggregateCommandSchema = Schema.Union([
  Schema.Struct({
    ...Struct.omit(DirectActorCommandSchema.fields, ['id']),
    ...aggregateFields,
    ...encoded,
  }),
  DirectSystemAggregateCommandSchema,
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
  Struct.omit(EncodedAgentServiceCommandSchema.fields, [
    'id',
    'origin',
    'pushIndex',
  ]),
);
export const ServiceInitializationInputSchema = Schema.Struct({
  ...Struct.omit(InitializationCommandSchema.fields, ['id']),
  ...serviceFields,
  ...encoded,
});
export const DirectSystemServiceCommandSchema = Schema.Struct({
  ...Struct.omit(TrustedCommandSchema.fields, ['id']),
  ...serviceFields,
  ...encoded,
});
export const DirectServiceCommandSchema = Schema.Union([
  Schema.Struct({
    ...Struct.omit(DirectActorCommandSchema.fields, ['id']),
    ...serviceFields,
    ...encoded,
  }),
  DirectSystemServiceCommandSchema,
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
  outcome: Schema.NullOr(CommandOutcomeSchema),
};
export const commandSchedulePosition = Schema.makeFilter(
  (
    command: ({ aggregateIndex: number } | { serviceIndex: number }) & {
      schedule?: typeof CommandScheduleSchema.Type;
    },
  ) =>
    command.schedule === undefined ||
    command.schedule.sourceIndex <
      ('aggregateIndex' in command
        ? command.aggregateIndex
        : command.serviceIndex) ||
    'A scheduled command must follow the evaluation that scheduled it',
);
export const serviceContinuationPosition = Schema.makeFilter(
  (
    command: (
      | typeof CommandSchema.Type
      | typeof AdmittedServiceSubscriptionCommandSchema.Type
    ) & { serviceIndex: number },
  ) =>
    command.origin !== 'continuation' ||
    command.sourceIndex < command.serviceIndex ||
    'A Service continuation must follow the command that emitted its operation',
);
export const aggregateContinuationPosition = Schema.makeFilter(
  (
    command: (
      | typeof CommandSchema.Type
      | typeof AdmittedAggregateSubscriptionCommandSchema.Type
    ) & { aggregateIndex: number },
  ) =>
    command.origin !== 'continuation' ||
    command.sourceIndex < command.aggregateIndex ||
    'An Aggregate continuation must follow the command that emitted its operation',
);
export const AdmittedServiceOriginalSchema =
  EncodedServiceCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        ...admittedResults,
        serviceIndex: positiveIndexSchema,
      }),
    ),
  ).check(serviceContinuationPosition, commandSchedulePosition);
export const AdmittedServiceCommandSchema = Schema.Union([
  ...AdmittedServiceOriginalSchema.members,
  ...AdmittedServiceSubscriptionCommandSchema.members,
]).check(
  serviceContinuationPosition,
  commandSchedulePosition,
  Schema.makeFilter(
    command =>
      command.origin !== 'subscription' ||
      Schema.is(Schema.toType(AdmittedServiceSubscriptionCommandSchema))(
        command,
      ),
  ),
);
export const AdmittedAggregateOriginalSchema =
  EncodedAggregateCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        ...admittedResults,
        aggregateIndex: positiveIndexSchema,
      }),
    ),
  ).check(aggregateContinuationPosition, commandSchedulePosition);
export const AdmittedAggregateCommandSchema = Schema.Union([
  ...AdmittedAggregateOriginalSchema.members,
  ...AdmittedAggregateSubscriptionCommandSchema.members,
]).check(
  aggregateContinuationPosition,
  commandSchedulePosition,
  Schema.makeFilter(
    command =>
      command.origin !== 'subscription' ||
      Schema.is(Schema.toType(AdmittedAggregateSubscriptionCommandSchema))(
        command,
      ),
  ),
);
const disposition = {
  dispositionChainHash: Schema.NullOr(LowercaseSha256Schema),
};
export const ServiceChainedCommandSchema =
  AdmittedServiceCommandSchema.mapMembers(
    Tuple.map(Schema.fieldsAssign(disposition)),
  ).check(serviceContinuationPosition, commandSchedulePosition);
export const AggregateChainedCommandSchema =
  AdmittedAggregateCommandSchema.mapMembers(
    Tuple.map(Schema.fieldsAssign(disposition)),
  ).check(aggregateContinuationPosition, commandSchedulePosition);

/** Nodes supply producer coordinates. Only the Chain can label the admitted origin. */
export const AggregateNodePushSchema = Schema.Struct(
  Struct.omit(EncodedActorAggregateCommandSchema.fields, ['id']),
);
export const ServiceNodePushSchema = Schema.Struct(
  Struct.omit(EncodedActorServiceCommandSchema.fields, ['id']),
);
