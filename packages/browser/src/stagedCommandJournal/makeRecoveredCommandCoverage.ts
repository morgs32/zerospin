import {
  matchesOutcomePrefix,
  type INodeCommandCoverage,
  type INodeRetention,
} from '@zerospin/core/Node/NodeCommandCoverage';
import { sessionSubmissionKey } from '@zerospin/core/Node/sessionSubmissionKey';
import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

export type IRecoveryCheckpoint = {
  nodeIndex: number;
  pushIndex: number;
  outcomeIndex: number;
  checkpointIndex: number;
  installed: { afterNodeIndex: number; pushIndex: number } | undefined;
};

type IRecoveryCommand = {
  sessionId: string;
  sessionIndex: number;
  commandName: string;
};
type IRecoveryResolution = { commandName: string };
type IRecoveryRecord<COMMAND, RESOLUTION> = {
  command: COMMAND;
  retention: INodeRetention | null;
  resolution: RESOLUTION | null;
};

/** Validate recovered interests separately from current-session command rows. */
export function makeRecoveredCommandCoverage<
  COMMAND extends IRecoveryCommand,
  RESOLUTION extends IRecoveryResolution,
>(props: { nodeId: string; resolutionIndex(resolution: RESOLUTION): number }) {
  const { nodeId, resolutionIndex } = props;
  const records = new Map<string, IRecoveryRecord<COMMAND, RESOLUTION>>();
  const outstanding = new Map<string, INodeRetention>();
  return {
    resetResolutions() {
      for (const record of records.values()) record.resolution = null;
    },
    register(command: COMMAND): boolean {
      const key = sessionSubmissionKey(command);
      const previous = records.get(key);
      if (previous !== undefined) return isEqual(previous.command, command);
      records.set(key, {
        command: structuredClone(command),
        retention: null,
        resolution: null,
      });
      return true;
    },
    validate: Effect.fn('validateRecoveredCommandCoverage')(function* (props: {
      coverage: readonly INodeCommandCoverage<RESOLUTION>[];
      checkpoint: IRecoveryCheckpoint & { sessionId: string };
    }) {
      const { coverage, checkpoint } = props;
      const current: INodeCommandCoverage<RESOLUTION>[] = [];
      const allocations = new Map(outstanding);
      const seen = new Set<string>();
      const updates: {
        record: IRecoveryRecord<COMMAND, RESOLUTION>;
        retention: INodeRetention;
        resolution: RESOLUTION | null;
      }[] = [];
      for (const entry of coverage) {
        const key = sessionSubmissionKey(entry);
        if (seen.has(key)) {
          return yield* makeZerospinError(
            'session-snapshot-pending-partition-invalid',
          );
        }
        seen.add(key);
        if (entry.nodeId !== null) {
          if (entry.nodeId !== nodeId) {
            return yield* makeZerospinError(
              'session-staged-coordinate-conflict',
            );
          }
          allocations.set(key, entry);
        }
        if (entry.sessionId === checkpoint.sessionId) {
          current.push(entry);
          continue;
        }
        const record = records.get(key);
        if (
          record === undefined ||
          record.command.commandName !== entry.commandName
        ) {
          return yield* makeZerospinError(
            'session-snapshot-pending-partition-invalid',
          );
        }
        if (entry.nodeId !== null) {
          const retention: INodeRetention = {
            sessionId: entry.sessionId,
            sessionIndex: entry.sessionIndex,
            nodeId: entry.nodeId,
            nodeIndex: entry.nodeIndex,
            pushIndex: entry.pushIndex,
          };
          if (
            (record.retention !== null &&
              !isEqual(record.retention, retention)) ||
            retention.nodeIndex > checkpoint.nodeIndex ||
            retention.pushIndex > checkpoint.pushIndex ||
            retention.pushIndex > retention.nodeIndex ||
            checkpoint.pushIndex - retention.pushIndex >
              checkpoint.nodeIndex - retention.nodeIndex
          ) {
            return yield* makeZerospinError(
              'session-staged-coordinate-conflict',
            );
          }
          // Core validates only the live Session's part of a delta. A recovered
          // allocation must also fit the producer's already installed prefix.
          const { installed } = checkpoint;
          if (installed) {
            const rows = retention.nodeIndex - installed.afterNodeIndex;
            const pushes = retention.pushIndex - installed.pushIndex;
            if (
              rows > 0
                ? pushes <= 0 || pushes > rows
                : pushes > 0 || pushes < rows
            ) {
              return yield* makeZerospinError(
                'session-staged-coordinate-conflict',
              );
            }
          }
          const resolution = entry.resolution;
          if (
            !matchesOutcomePrefix({
              pushIndex: retention.pushIndex,
              outcomeIndex: checkpoint.outcomeIndex,
              resolved: record.resolution !== null || resolution !== null,
            })
          ) {
            return yield* makeZerospinError('session-snapshot-receipt-invalid');
          }
          if (resolution !== null) {
            const index = resolutionIndex(resolution);
            if (
              resolution.commandName !== record.command.commandName ||
              !Number.isSafeInteger(index) ||
              index < 1 ||
              index > checkpoint.checkpointIndex ||
              (record.resolution !== null &&
                !isEqual(record.resolution, resolution))
            ) {
              return yield* makeZerospinError(
                'session-snapshot-receipt-invalid',
              );
            }
          }
          updates.push({
            record,
            retention,
            resolution:
              resolution === null ? null : structuredClone(resolution),
          });
        } else if (entry.resolution !== null || record.retention !== null) {
          return yield* makeZerospinError('session-staged-coordinate-conflict');
        }
      }

      // The Session installer sees only its own rows. Check interleaved
      // allocations before splitting them across SQL and recovery metadata.
      const ordered = [...allocations.values()].sort(
        (a, b) => a.nodeIndex - b.nodeIndex,
      );
      for (let index = 1; index < ordered.length; index++) {
        const previous = ordered[index - 1]!;
        const next = ordered[index]!;
        const advance = next.pushIndex - previous.pushIndex;
        if (advance <= 0 || advance > next.nodeIndex - previous.nodeIndex) {
          return yield* makeZerospinError('session-staged-coordinate-conflict');
        }
      }
      return {
        current,
        commit() {
          for (const entry of coverage) {
            const key = sessionSubmissionKey(entry);
            if (entry.resolution !== null) outstanding.delete(key);
            else if (entry.nodeId !== null) outstanding.set(key, entry);
          }
          for (const { record, retention, resolution } of updates) {
            record.retention = retention;
            if (resolution !== null) record.resolution = resolution;
          }
        },
      };
    }),
  };
}
