import { makeZerospinError, PublicFailureSchema } from '@zerospin/error';
import * as Schema from 'effect/Schema';

import { BrowserCommandSchema } from '../contracts/BrowserCommandSchema.ts';
import { decodeCommandOutcomeColumns } from '../contracts/commandOutcomeColumns.ts';
import { ActorDeltaSchema } from '../models/ActorDeltaSchema.ts';
import { assertNodePayloadBinding } from '../Node/assertNodeCommandPayload.ts';
import type { IServiceExposedCommand } from '../serviceSession/types.ts';

import type { IServiceNodeCommandRow } from './ServiceNode.ts';
import { ServiceNodeCommandSchema } from './ServiceNodeCommandSchema.ts';
import type { IServiceNodeCommand, IServiceNodeDefinition } from './types.ts';

/** A refusal has no assigned command. Only an execution has a position, hash and outcome. */
export function readServiceExecution(
  row: Pick<
    IServiceNodeCommandRow,
    | 'id'
    | 'failure'
    | 'executedServiceIndex'
    | 'executedDispositionChainHash'
    | 'disposition'
    | 'result'
    | 'finalizedAt'
  >,
) {
  const outcome = decodeCommandOutcomeColumns(row);
  const { executedServiceIndex: index, executedDispositionChainHash: hash } =
    row;
  if (
    outcome === null
      ? index !== null || hash !== null
      : row.id === null ||
        row.failure !== null ||
        index === null ||
        !Number.isSafeInteger(index) ||
        index < 1 ||
        hash === null ||
        !/^[a-f0-9]{64}$/u.test(hash)
  ) {
    throw makeZerospinError('node-outcome-conflict');
  }
  return outcome;
}

export function readServiceNodeCommand(
  row: IServiceNodeCommandRow,
  nodeId: string,
  definition: IServiceNodeDefinition,
): Extract<IServiceNodeCommand, { nodeId: string }> {
  if (
    !Number.isSafeInteger(row.nodeIndex) ||
    row.nodeIndex < 1 ||
    row.sessionId === null ||
    row.sessionIndex === null ||
    !Number.isSafeInteger(row.sessionIndex) ||
    row.sessionIndex < 1 ||
    row.pushIndex === null ||
    !Number.isSafeInteger(row.pushIndex) ||
    row.pushIndex < 1 ||
    row.payload === null ||
    row.stagingOutcome === null ||
    row.serviceIndex !== null ||
    row.dispositionChainHash !== null ||
    row.exposedDelta !== null ||
    (row.failure !== null &&
      (row.id !== null || !Schema.is(PublicFailureSchema)(row.failure)))
  ) {
    throw makeZerospinError({ code: 'node-command-input-missing' });
  }
  readServiceExecution(row);
  const contract = definition.lock.contracts[row.commandName];
  if (
    !Object.hasOwn(definition.lock.contracts, row.commandName) ||
    contract === undefined ||
    contract.commandName !== row.commandName
  ) {
    throw makeZerospinError('node-command-contract-mismatch');
  }
  const { identity } = definition;
  assertNodePayloadBinding(
    row,
    identity.claims,
    definition.lock.identityBindings,
  );
  return Schema.decodeUnknownSync(ServiceNodeCommandSchema.members[1])({
    id: row.id,
    sessionId: row.sessionId,
    sessionIndex: row.sessionIndex,
    commandName: row.commandName,
    payload: row.payload,
    contractVersion: contract.version,
    serviceName: identity.serviceName,
    actorName: identity.actorName,
    actorVersion: identity.actorVersion,
    sessionName: identity.sessionName,
    claims: identity.claims,
    stagingOutcome: row.stagingOutcome,
    nodeId,
    nodeIndex: row.nodeIndex,
    pushIndex: row.pushIndex,
  });
}

export function readServiceFinalCommand(
  row: IServiceNodeCommandRow,
  nodeId: string,
): IServiceExposedCommand & Readonly<{ nodeId: string; nodeIndex: number }> {
  if (
    row.id === null ||
    row.sessionId !== null ||
    row.sessionIndex !== null ||
    !Number.isSafeInteger(row.nodeIndex) ||
    row.nodeIndex < 1 ||
    row.serviceIndex === null ||
    !Number.isSafeInteger(row.serviceIndex) ||
    row.serviceIndex < 1 ||
    row.dispositionChainHash === null ||
    row.exposedDelta === null ||
    row.pushIndex !== null ||
    row.payload !== null ||
    row.stagingOutcome !== null ||
    readServiceExecution(row) !== null
  ) {
    throw makeZerospinError({ code: 'node-command-final-missing' });
  }
  return {
    nodeId,
    nodeIndex: row.nodeIndex,
    id: row.id,
    commandName: row.commandName,
    delta: Schema.decodeUnknownSync(ActorDeltaSchema)(row.exposedDelta),
    failure: Schema.decodeUnknownSync(BrowserCommandSchema.fields.failure)(
      row.failure,
    ),
    serviceIndex: row.serviceIndex,
    dispositionChainHash: row.dispositionChainHash,
  };
}
