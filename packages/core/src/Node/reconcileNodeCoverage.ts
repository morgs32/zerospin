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
  failure: unknown;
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
    const coordinates: { nodeIndex: number; pushIndex: number }[] = [];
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
          delivery.pushIndex - entry.pushIndex >
            delivery.nodeIndex - entry.nodeIndex ||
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
                !isEqual(row.failure, resolution.failure)))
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
      const nodeIndex = entry?.nodeIndex ?? row.nodeIndex;
      const pushIndex = entry?.pushIndex ?? row.pushIndex;
      if (
        nodeIndex === null ||
        pushIndex === null ||
        pushIndex > delivery.pushIndex
      ) {
        return yield* makeZerospinError('session-staged-coordinate-conflict');
      }
      coordinates.push({ nodeIndex, pushIndex });
      // A later resolution may sit beyond a gap. The first push after the
      // contiguous prefix is the gap itself and must still be unresolved.
      const resolved = resolvedAt !== null || Boolean(entry?.resolution);
      if (
        (pushIndex <= delivery.outcomeIndex && !resolved) ||
        (pushIndex === delivery.outcomeIndex + 1 && resolved)
      ) {
        return yield* makeZerospinError('session-snapshot-receipt-invalid');
      }
    }
    if (evidence.size) {
      return yield* makeZerospinError(
        'session-snapshot-pending-partition-invalid',
      );
    }
    // Other Sessions can interleave originals. Each later original consumes at
    // least one push and cannot consume more pushes than intervening Node rows.
    coordinates.sort((a, b) => a.nodeIndex - b.nodeIndex);
    let previous = { nodeIndex: 0, pushIndex: 0 };
    for (const current of coordinates) {
      const advance = current.pushIndex - previous.pushIndex;
      if (advance <= 0 || advance > current.nodeIndex - previous.nodeIndex) {
        return yield* makeZerospinError('session-staged-coordinate-conflict');
      }
      previous = current;
    }
    return { allocations, uncovered };
  },
);
