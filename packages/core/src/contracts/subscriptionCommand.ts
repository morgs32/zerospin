import { makeZerospinError } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as Tuple from 'effect/Tuple';

import { VersionSchema } from '../declaration/VersionSchema.ts';
import {
  AggregatePublisherSubscriptionPayloads,
  hasDistinctSelectionRows,
  isSelectionCommand,
  SelectionPositionSchema,
  ServicePublisherSubscriptionPayloads,
} from '../models/selectionInput.ts';
import type { IRef } from '../models/types.ts';

import type { IContractEvaluationRequest, IContractRelease } from './types.ts';

const envelope = {
  contractVersion: Schema.Literal(1),
  origin: Schema.Literal('subscription'),
  publisherName: Schema.NonEmptyString,
  publisherVersion: VersionSchema,
  sourceIndex: SelectionPositionSchema,
};

const aggregateDestination = {
  ...envelope,
  aggregateId: Schema.NonEmptyString,
};
const fromService = ServicePublisherSubscriptionPayloads;
const fromAggregate = AggregatePublisherSubscriptionPayloads;

const AggregateSubscriptionCommandSchema = Schema.Union([
  Schema.Struct({
    ...aggregateDestination,
    commandName: Schema.Literal('startSubscription'),
    payload: fromService.startSubscription,
  }),
  Schema.Struct({
    ...aggregateDestination,
    commandName: Schema.Literal('applySubscriptionDelta'),
    payload: fromService.applySubscriptionDelta,
  }).check(Schema.makeFilter(checkDelta)),
  Schema.Struct({
    ...aggregateDestination,
    commandName: Schema.Literal('endSubscription'),
    payload: fromService.endSubscription,
  }),
]);

const ServiceSubscriptionCommandSchema = Schema.Union([
  Schema.Struct({
    ...envelope,
    commandName: Schema.Literal('startSubscription'),
    payload: fromAggregate.startSubscription,
  }),
  Schema.Struct({
    ...envelope,
    commandName: Schema.Literal('applySubscriptionDelta'),
    payload: fromAggregate.applySubscriptionDelta,
  }).check(Schema.makeFilter(checkDelta)),
  Schema.Struct({
    ...envelope,
    commandName: Schema.Literal('endSubscription'),
    payload: fromAggregate.endSubscription,
  }),
]);

const admittedFields = {
  id: makeAbbreviationIdSchema('cmd'),
  admittedAt: Schema.DateFromString,
};
const destinationIndex = Schema.Number.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
);

/** Private admission adds Chain identity and order to the verified envelope. */
export const AdmittedAggregateSubscriptionCommandSchema =
  AggregateSubscriptionCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        ...admittedFields,
        aggregateName: Schema.NonEmptyString,
        aggregateIndex: destinationIndex,
      }),
    ),
  ).check(
    Schema.makeFilter(
      command =>
        command.commandName !== 'applySubscriptionDelta' || checkDelta(command),
    ),
  );

export const AdmittedServiceSubscriptionCommandSchema =
  ServiceSubscriptionCommandSchema.mapMembers(
    Tuple.map(
      Schema.fieldsAssign({
        ...admittedFields,
        serviceName: Schema.NonEmptyString,
        serviceIndex: destinationIndex,
      }),
    ),
  ).check(
    Schema.makeFilter(
      command =>
        command.commandName !== 'applySubscriptionDelta' || checkDelta(command),
    ),
  );

export type IAdmittedAggregateSubscriptionCommand =
  typeof AdmittedAggregateSubscriptionCommandSchema.Type;
export type IAdmittedServiceSubscriptionCommand =
  typeof AdmittedServiceSubscriptionCommandSchema.Type;

function checkDelta(command: {
  sourceIndex: number;
  payload: {
    previousSourceIndex: number;
    upserted: readonly IRef[];
    deleted: readonly IRef[];
  };
}) {
  const { sourceIndex, payload } = command;
  if (payload.previousSourceIndex >= sourceIndex) {
    return 'Expected previousSourceIndex below sourceIndex';
  }
  return (
    hasDistinctSelectionRows(payload.upserted, payload.deleted) ||
    'Expected each changed row once per delta'
  );
}

const strict = { onExcessProperty: 'error' } as const;
export const decodeAggregateSubscriptionCommand = Schema.decodeUnknownSync(
  AggregateSubscriptionCommandSchema,
  strict,
);
export const decodeServiceSubscriptionCommand = Schema.decodeUnknownSync(
  ServiceSubscriptionCommandSchema,
  strict,
);

export type IAggregateSubscriptionCommand =
  typeof AggregateSubscriptionCommandSchema.Type;
export type IServiceSubscriptionCommand =
  typeof ServiceSubscriptionCommandSchema.Type;

type ISubscriptionScope = Readonly<{
  publisherName: string;
  publisherVersion: number;
  subscription: string;
}>;

const scopes = new WeakMap<IContractRelease, ISubscriptionScope>();

export function bindSubscriptionCommand<C extends IContractRelease>(
  contract: C,
  scope: ISubscriptionScope,
): C {
  if (scopes.has(contract))
    throw new Error('Subscription contract already bound');
  scopes.set(contract, Object.freeze({ ...scope }));
  return contract;
}

export function usesPrivateSubscriptionEnvelope(
  command: unknown,
): command is { origin: 'subscription' } {
  return (
    typeof command === 'object' &&
    command !== null &&
    'origin' in command &&
    command.origin === 'subscription' &&
    // Hosted Chains still execute generated selection contracts via their payload codecs.
    !(
      'commandName' in command &&
      typeof command.commandName === 'string' &&
      isSelectionCommand(command.commandName)
    )
  );
}

function checkSubscriptionCommand(command: unknown) {
  const schema =
    usesPrivateSubscriptionEnvelope(command) && 'aggregateId' in command
      ? AggregateSubscriptionCommandSchema
      : ServiceSubscriptionCommandSchema;
  return Schema.decodeUnknownOption(Schema.toType(schema), strict)(command);
}

export function isSubscriptionCommand(
  command: unknown,
): command is IAggregateSubscriptionCommand | IServiceSubscriptionCommand {
  return (
    usesPrivateSubscriptionEnvelope(command) &&
    Option.isSome(checkSubscriptionCommand(command))
  );
}

/** Check the selected declaration. Source authority belongs to admission. */
export function subscriptionInvocationError(
  contract: IContractRelease,
  command: IContractEvaluationRequest['command'],
) {
  const scope = scopes.get(contract);
  if (!scope && !usesPrivateSubscriptionEnvelope(command)) return;
  if (
    !scope ||
    !usesPrivateSubscriptionEnvelope(command) ||
    command.commandName !== contract.commandName ||
    command.contractVersion !== contract.version ||
    !('publisherName' in command) ||
    command.publisherName !== scope.publisherName ||
    command.publisherVersion !== scope.publisherVersion ||
    command.payload.subscription !== scope.subscription
  ) {
    return makeZerospinError('validate-command-payload-failed');
  }
  return undefined;
}
