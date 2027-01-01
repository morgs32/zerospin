import { ActorAccessSchema } from '@zerospin/core/actor/ActorAccessSchema';
import type { ICommandOutcomeColumns } from '@zerospin/core/contracts/commandOutcomeColumns';
import {
  CommandScheduleSchema,
  OperationDeclarationSchema,
  type CommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import type {
  IAdmittedAggregateSubscriptionCommand,
  IAdmittedServiceSubscriptionCommand,
} from '@zerospin/core/contracts/subscriptionCommand';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import { pickBy } from 'es-toolkit';

import { decodePendingCommandOutcomeRow } from './commandOutcomeStorage.js';

/** Root Chains and VersionChains retain the same authority and source evidence. */
export const commandProvenanceShape = {
  origin: primitives.enum({
    values: [
      'direct',
      'initialization',
      'session',
      'scheduled',
      'operation',
      'continuation',
      'subscription',
    ],
  }),
  publisherName: primitives.text({ nullable: true }),
  publisherVersion: primitives.integer({ nullable: true }),
  admittedAt: primitives.text({ nullable: true }),
  actorName: primitives.text({ nullable: true }),
  actorAccess: primitives.json({ schema: ActorAccessSchema, nullable: true }),
  actorVersion: primitives.integer({ nullable: true }),
  claims: primitives.json({
    schema: Schema.Record(Schema.String, Schema.Unknown),
    nullable: true,
  }),
  schedule: primitives.json({ schema: CommandScheduleSchema, nullable: true }),
  agentName: primitives.text({ nullable: true }),
  agentVersion: primitives.integer({ nullable: true }),
  nodeId: primitives.text({ nullable: true }),
  sessionName: primitives.text({ nullable: true }),
  sessionId: primitives.text({ nullable: true }),
  sessionIndex: primitives.integer({ nullable: true }),
  pushIndex: primitives.integer({ nullable: true }),
  source: primitives.text({ nullable: true }),
  sourceIndex: primitives.integer({ nullable: true }),
  operationIndex: primitives.integer({ nullable: true }),
  declaration: primitives.json({
    schema: OperationDeclarationSchema,
    nullable: true,
  }),
};

type IAdmittedSubscription =
  | IAdmittedAggregateSubscriptionCommand
  | IAdmittedServiceSubscriptionCommand;

export function encodeCommandProvenance(
  command: typeof CommandSchema.Type | IAdmittedSubscription,
) {
  return {
    actorAccess: null,
    origin: command.origin,
    publisherName:
      command.origin === 'subscription' ? command.publisherName : null,
    publisherVersion:
      command.origin === 'subscription' ? command.publisherVersion : null,
    admittedAt:
      command.origin === 'subscription'
        ? command.admittedAt.toISOString()
        : null,
    actorName: 'actorName' in command ? command.actorName : null,
    actorVersion: 'actorName' in command ? command.actorVersion : null,
    claims: 'claims' in command ? command.claims : null,
    schedule: 'schedule' in command ? command.schedule : null,
    agentName: 'agentName' in command ? command.agentName : null,
    agentVersion: 'agentName' in command ? command.agentVersion : null,
    nodeId: 'nodeId' in command ? command.nodeId : null,
    sessionName: 'sessionName' in command ? command.sessionName : null,
    sessionId: 'sessionId' in command ? command.sessionId : null,
    sessionIndex: 'sessionIndex' in command ? command.sessionIndex : null,
    pushIndex: 'pushIndex' in command ? command.pushIndex : null,
    source: 'source' in command ? command.source : null,
    sourceIndex: 'sourceIndex' in command ? command.sourceIndex : null,
    operationIndex: 'operationIndex' in command ? command.operationIndex : null,
    declaration: 'declaration' in command ? command.declaration : null,
  };
}

/** Only a successful original can emit work. Once compacted, its outbox owns the binding. */
export const validateContinuationParent = Effect.fn(
  'validateContinuationParent',
)(function* (props: {
  parent:
    | ({
        id: string;
        version: number | null;
        commandName: string;
      } & ICommandOutcomeColumns)
    | undefined;
  parentCommandId: string;
  sourceIndex: number;
  version: number;
  declaration?: typeof OperationDeclarationSchema.Type | undefined;
  compactedThroughIndex: number;
  code:
    | 'command-continuation-unregistered'
    | 'external-continuation-assignment-mismatch';
}) {
  const {
    parent,
    parentCommandId,
    sourceIndex,
    version,
    declaration,
    compactedThroughIndex,
    code,
  } = props;
  if (parent === undefined) {
    if (sourceIndex <= compactedThroughIndex) return;
    return yield* makeZerospinError(code);
  }
  const outcome = yield* decodePendingCommandOutcomeRow(parent).pipe(
    mapParseError({ code, prefix: 'Invalid continuation parent outcome' }),
  );
  if (
    parent.id !== parentCommandId ||
    parent.version !== version ||
    outcome?._tag !== 'Success' ||
    (declaration !== undefined &&
      parent.commandName !== declaration.commandName)
  ) {
    return yield* makeZerospinError(code);
  }
});

/** Keep every populated column so strict decoding rejects contradictory provenance. */
export function commandInput(row: Readonly<Record<string, unknown>>) {
  const {
    actorAccess: _actorAccess,
    disposition: _disposition,
    result: _result,
    finalizedAt: _finalizedAt,
    operations: _operations,
    dispositionChainHash: _hash,
    aggregateIndex: _aggregateIndex,
    serviceIndex: _serviceIndex,
    ...fields
  } = row;
  return pickBy(fields, value => value !== null);
}

const decodeSubscriptionPayload = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.JsonObject),
);

/** Retain every populated provenance column for strict family-specific validation. */
export function subscriptionInput(row: Readonly<Record<string, unknown>>) {
  return {
    ...commandInput(row),
    ...(row.aggregateIndex === undefined
      ? { serviceIndex: row.serviceIndex }
      : { aggregateIndex: row.aggregateIndex }),
    ...(row.actorAccess === null ? {} : { actorAccess: row.actorAccess }),
    payload: Option.getOrNull(decodeSubscriptionPayload(row.payload)),
  };
}
