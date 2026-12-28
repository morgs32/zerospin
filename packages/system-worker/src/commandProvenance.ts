import {
  ActorAccessSchema,
  type IActorAccess,
} from '@zerospin/core/actor/ActorAccessSchema';
import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import {
  OperationDeclarationSchema,
  type CommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { primitives } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';
import { pickBy } from 'es-toolkit';

/** Root Chains and VersionChains retain the same authority and source evidence. */
export const commandProvenanceShape = {
  kind: primitives.enum({ values: ['actor', 'agent', 'continuation'] }),
  origin: primitives.text({ nullable: true }),
  actorName: primitives.text({ nullable: true }),
  actorAccess: primitives.json({ schema: ActorAccessSchema, nullable: true }),
  actorVersion: primitives.integer({ nullable: true }),
  claims: primitives.json({
    schema: Schema.Record(Schema.String, Schema.Unknown),
    nullable: true,
  }),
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
  parentCommandId: primitives.text({ nullable: true }),
  branch: primitives.text({ nullable: true }),
  declaration: primitives.json({
    schema: OperationDeclarationSchema,
    nullable: true,
  }),
};

export function encodeCommandProvenance(command: typeof CommandSchema.Type) {
  const external =
    'externalOrigin' in command ? command.externalOrigin : undefined;
  return {
    kind: command.kind,
    actorAccess: null,
    origin: 'origin' in command ? command.origin : null,
    actorName: command.kind === 'actor' ? command.actorName : null,
    actorVersion: command.kind === 'actor' ? command.actorVersion : null,
    claims: 'claims' in command ? command.claims : null,
    agentName: command.kind === 'agent' ? command.agentName : null,
    agentVersion: command.kind === 'agent' ? command.agentVersion : null,
    nodeId: 'nodeId' in command ? command.nodeId : null,
    sessionName: 'sessionName' in command ? command.sessionName : null,
    sessionId: 'sessionId' in command ? command.sessionId : null,
    sessionIndex: 'sessionIndex' in command ? command.sessionIndex : null,
    pushIndex: 'pushIndex' in command ? command.pushIndex : null,
    source: 'source' in command ? command.source : null,
    sourceIndex: 'sourceIndex' in command ? command.sourceIndex : null,
    operationIndex:
      'operationIndex' in command
        ? command.operationIndex
        : (external?.operationIndex ?? null),
    parentCommandId: external?.parentCommandId ?? null,
    branch: command.kind === 'continuation' ? command.branch : null,
    declaration: 'declaration' in command ? command.declaration : null,
  };
}

// Only an authenticated original has a decision. A denial bypasses the entire program.
export function validOriginalAccess(command: {
  actorAccess?: IActorAccess;
  outcome: ICommandOutcome;
  operations: readonly unknown[];
}) {
  if (!('claims' in command)) return command.actorAccess === undefined;
  if (!command.actorAccess) return false;
  return (
    command.actorAccess._tag === 'Authorized' ||
    (command.outcome.result._tag === 'Failure' &&
      command.outcome.result.failure.code === 'actor-access-denied' &&
      command.operations.length === 0)
  );
}

/** Keep every populated column so strict decoding rejects contradictory provenance. */
export function commandInput(row: Readonly<Record<string, unknown>>) {
  const {
    parentCommandId,
    operationIndex,
    payload,
    actorAccess: _actorAccess,
    outcome: _outcome,
    operations: _operations,
    dispositionChainHash: _hash,
    payloadFailure: _failure,
    aggregateIndex: _aggregateIndex,
    serviceIndex: _serviceIndex,
    ...fields
  } = row;
  return {
    ...pickBy(fields, value => value !== null),
    payload,
    ...(parentCommandId !== null
      ? { externalOrigin: { parentCommandId, operationIndex } }
      : operationIndex !== null
        ? { operationIndex }
        : {}),
  };
}
