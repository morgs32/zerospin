import type { ICommandOutcome } from '@zerospin/core/contracts/CommandOutcomeSchema';
import type { ActorCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import * as Schema from 'effect/Schema';

const payload = Schema.fromJsonString(Schema.Json);

/** Record only the submitted contract and its original result, excluding authority and execution internals. */
export function historySubmission(
  command: {
    id: typeof ActorCommandSchema.fields.id.Type;
    actorName: string;
    actorVersion: number;
    commandName: string;
    contractVersion: number;
    payload: string | null;
    outcome: ICommandOutcome;
  } & (
    | {
        origin: 'session';
        sessionId: typeof ActorCommandSchema.fields.sessionId.Type;
        sessionIndex: number;
      }
    | { origin: 'direct' }
  ),
) {
  return {
    id: command.id,
    actorName: command.actorName,
    actorVersion: command.actorVersion,
    commandName: command.commandName,
    contractVersion: command.contractVersion,
    payload:
      command.payload === null
        ? null
        : Schema.decodeUnknownSync(payload)(command.payload),
    sessionId: command.origin === 'session' ? command.sessionId : null,
    sessionIndex: command.origin === 'session' ? command.sessionIndex : null,
    outcome: {
      ...command.outcome.result,
      phase: 'execution' as const,
      finalizedAt: command.outcome.finalizedAt,
    },
  };
}
