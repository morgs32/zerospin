import type { ICommandHistoryEntry } from '@zerospin/core/commandHistory/types';
import * as Schema from 'effect/Schema';

const decodePayload = Schema.decodeSync(Schema.fromJsonString(Schema.Json));

export function stagedEntry(
  definition: {
    actorName: string;
    actorVersion: number;
    contracts: Readonly<Record<string, { version: number }>>;
  },
  sessionId: string,
  row: {
    sessionIndex: number;
    commandName: string;
    payload: string;
    stagingOutcome: ICommandHistoryEntry['stagingOutcome'];
  },
): ICommandHistoryEntry {
  const { actorName, actorVersion, contracts } = definition;
  const { sessionIndex, commandName, payload, stagingOutcome } = row;
  return {
    commandName,
    sessionId,
    sessionIndex,
    actorName,
    actorVersion,
    contractVersion: contracts[commandName]!.version,
    payload: decodePayload(payload),
    stagingOutcome,
    actorCommandIndex: null,
    id: null,
    outcome: null,
  };
}
