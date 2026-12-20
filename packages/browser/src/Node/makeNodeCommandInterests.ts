import { assertSameNodeCommand } from '@zerospin/core/Node/assertSameNodeCommand';
import type {
  INodeCommandCoverage,
  NodeCommandAllocationSchema,
} from '@zerospin/core/Node/NodeCommandCoverage';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';

/** Attachment-local interests retain exact commands until installation of their resolutions. */
export function makeNodeCommandInterests<
  COMMAND extends typeof NodeCommandAllocationSchema.Type & {
    sessionId: string;
    sessionIndex: number;
  },
>() {
  const commands = new Map<string, COMMAND>();
  return {
    add(inputs: readonly COMMAND[]) {
      const additions = new Map<string, COMMAND>();
      for (const command of inputs) {
        const key = sessionSubmissionKey(command);
        const previous = additions.get(key) ?? commands.get(key);
        if (previous !== undefined) {
          assertSameNodeCommand(previous, command);
        }
        if (previous === undefined || command.nodeId !== null) {
          additions.set(key, command);
        }
      }
      for (const [key, command] of additions) commands.set(key, command);
    },
    rejected(command: COMMAND) {
      const key = sessionSubmissionKey(command);
      // An older request or an installed allocation still owns its interest.
      if (commands.get(key) === command) commands.delete(key);
    },
    installed(coverage: readonly INodeCommandCoverage<unknown>[]) {
      for (const entry of coverage) {
        const key = sessionSubmissionKey(entry);
        const command = commands.get(key);
        if (entry.resolution !== null) {
          commands.delete(key);
        } else if (command && entry.nodeId !== null) {
          commands.set(key, {
            ...command,
            nodeId: entry.nodeId,
            nodeIndex: entry.nodeIndex,
            pushIndex: entry.pushIndex,
          });
        }
      }
    },
    read: () => [...commands.values()],
    clear: () => commands.clear(),
  };
}
