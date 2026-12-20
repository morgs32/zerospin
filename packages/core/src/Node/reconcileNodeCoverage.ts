import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';
import { isEqual } from 'es-toolkit';

import type { ISessionId } from '../aggregateSession/types.ts';

import type { INodeCommandCoverage } from './NodeCommandCoverage.ts';

type IOriginal = {
  sessionIndex: number;
  commandName: string;
  nodeId: string | null;
  nodeIndex: number | null;
  pushIndex: number | null;
  failure: string | null;
};

const positive = (index: number | null): index is number =>
  index !== null && Number.isSafeInteger(index) && index > 0;

/** Match each allocation to its local input. Only snapshots repeat all outstanding evidence. */
export const reconcileNodeCoverage = Effect.fn('reconcileNodeCoverage')(
  function* <
    ROW extends IOriginal,
    RESOLUTION extends { id: string; commandName: string; failure: unknown },
  >(props: {
    rows: readonly ROW[];
    sessionId: ISessionId;
    delivery: {
      _tag: 'Snapshot' | 'Delta';
      metadata: { nodeId: string };
      nodeIndex: number;
      pushIndex: number;
      outcomeIndex: number;
      commandCoverage: readonly INodeCommandCoverage<RESOLUTION>[];
    };
    checkpoint: number;
    position(command: ROW | RESOLUTION): number | null;
    replaceCheckpoint: boolean;
  }) {
    const {
      rows,
      sessionId,
      delivery,
      checkpoint,
      position,
      replaceCheckpoint,
    } = props;
    const evidence = new Map(
      delivery.commandCoverage.map(entry => [entry.sessionIndex, entry]),
    );
    if (evidence.size !== delivery.commandCoverage.length) {
      return yield* makeZerospinError(
        'session-snapshot-pending-partition-invalid',
      );
    }
    const allocations = [];
    const uncovered: ROW[] = [];
    const pushes = new Set<number>();
    const finals = new Set<string>();
    for (const row of rows) {
      const entry = evidence.get(row.sessionIndex);
      evidence.delete(row.sessionIndex);
      if (
        entry &&
        (entry.sessionId !== sessionId || entry.commandName !== row.commandName)
      ) {
        return yield* makeZerospinError(
          'session-snapshot-pending-partition-invalid',
        );
      }
      if (
        (row.nodeId === null) !== (row.nodeIndex === null) ||
        (row.nodeId === null) !== (row.pushIndex === null) ||
        (row.nodeId !== null &&
          (!positive(row.nodeIndex) || !positive(row.pushIndex)))
      ) {
        return yield* makeZerospinError('session-staged-coordinate-conflict');
      }
      if (row.nodeId !== null && row.nodeId !== delivery.metadata.nodeId) {
        return yield* makeZerospinError('node-epoch-changed');
      }
      const resolvedAt = position(row);
      if (entry && entry.nodeId !== null) {
        if (
          entry.nodeId !== delivery.metadata.nodeId ||
          !positive(entry.nodeIndex) ||
          entry.nodeIndex > delivery.nodeIndex ||
          !positive(entry.pushIndex) ||
          entry.pushIndex > delivery.pushIndex ||
          entry.pushIndex > entry.nodeIndex ||
          (row.nodeId !== null &&
            (entry.nodeIndex !== row.nodeIndex ||
              entry.pushIndex !== row.pushIndex))
        ) {
          return yield* makeZerospinError('session-staged-coordinate-conflict');
        }
        if (replaceCheckpoint && resolvedAt !== null) continue;
        const resolution = entry.resolution;
        if (resolution !== null) {
          const index = position(resolution);
          if (
            resolution.commandName !== row.commandName ||
            !resolution.id ||
            finals.has(resolution.id) ||
            !positive(index) ||
            index > checkpoint ||
            (resolvedAt !== null &&
              (resolvedAt !== index ||
                !isEqual(
                  row.failure === null ? null : JSON.parse(row.failure),
                  resolution.failure,
                )))
          ) {
            return yield* makeZerospinError('session-snapshot-receipt-invalid');
          }
          finals.add(resolution.id);
        }
        allocations.push(entry);
      } else {
        // An absence at capture cannot withdraw coordinates learned after that prefix.
        if (
          entry &&
          (entry.nodeIndex !== null ||
            entry.pushIndex !== null ||
            entry.resolution !== null ||
            (row.nodeIndex !== null && row.nodeIndex <= delivery.nodeIndex))
        ) {
          return yield* makeZerospinError('session-staged-coordinate-conflict');
        }
        if (resolvedAt !== null) continue;
        if (row.nodeIndex === null || row.nodeIndex > delivery.nodeIndex) {
          uncovered.push(row);
          continue;
        }
        if (delivery._tag === 'Snapshot') {
          return yield* makeZerospinError(
            'session-snapshot-pending-partition-invalid',
          );
        }
      }
      const pushIndex = entry?.pushIndex ?? row.pushIndex;
      if (
        pushIndex === null ||
        pushes.has(pushIndex) ||
        pushIndex > delivery.pushIndex
      ) {
        return yield* makeZerospinError('session-staged-coordinate-conflict');
      }
      pushes.add(pushIndex);
      if (
        pushIndex <= delivery.outcomeIndex &&
        resolvedAt === null &&
        !entry?.resolution
      ) {
        return yield* makeZerospinError('session-snapshot-receipt-invalid');
      }
    }
    if (evidence.size) {
      return yield* makeZerospinError(
        'session-snapshot-pending-partition-invalid',
      );
    }
    return { allocations, uncovered };
  },
);
