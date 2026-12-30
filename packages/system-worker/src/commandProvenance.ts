import { ActorAccessSchema } from '@zerospin/core/actor/ActorAccessSchema';
import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import {
  OperationDeclarationSchema,
  type CommandSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { primitives } from '@zerospin/shapes';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { pickBy } from 'es-toolkit';

/** Root Chains and VersionChains retain the same authority and source evidence. */
export const commandProvenanceShape = {
  kind: primitives.enum({
    values: ['actor', 'system', 'agent', 'continuation'],
  }),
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
  declaration: primitives.json({
    schema: OperationDeclarationSchema,
    nullable: true,
  }),
};

export function encodeCommandProvenance(command: typeof CommandSchema.Type) {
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
    operationIndex: 'operationIndex' in command ? command.operationIndex : null,
    declaration: 'declaration' in command ? command.declaration : null,
  };
}

/** Only a successful original can emit work. Once compacted, its outbox owns the binding. */
export const validateContinuationParent = Effect.fn(
  'validateContinuationParent',
)(function* (props: {
  parent:
    | {
        id: string;
        version: number;
        commandName: string;
        outcome: string | null;
      }
    | undefined;
  parentCommandId: string;
  sourceIndex: number;
  version: number;
  declaration?: typeof OperationDeclarationSchema.Type | undefined;
  compactedThroughIndex: number;
  outcomeCodec: Schema.Codec<ICommandOutcome | null, string | null>;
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
    outcomeCodec,
    code,
  } = props;
  if (parent === undefined) {
    if (sourceIndex <= compactedThroughIndex) return;
    return yield* makeZerospinError(code);
  }
  const outcome = yield* Schema.decodeEffect(outcomeCodec)(parent.outcome).pipe(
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
    outcome: _outcome,
    operations: _operations,
    dispositionChainHash: _hash,
    aggregateIndex: _aggregateIndex,
    serviceIndex: _serviceIndex,
    ...fields
  } = row;
  return pickBy(fields, value => value !== null);
}
