import { makeZerospinError } from '@zerospin/error';
import { isEqual } from 'es-toolkit';

import type { IEncodedResourceShape, IRef } from '../models/types.ts';

import { selectNodeCommandCoverage } from './NodeCommandCoverage.ts';
import { sessionSubmissionKey } from './sessionSubmissionKey.ts';
import type {
  INodeDelta,
  INodeEvidence,
  INodePublication,
  INodeStream,
  INodeSubscriber,
} from './types.ts';

// One pending delivery per subscriber. Full recovery snapshots are captured only on demand.
const maxPendingEntries = 256;
const rowKey = (row: IRef) => JSON.stringify([row.modelName, row.id]);

/** Keep the last complete write per row and the strongest matching evidence per original. */
export function coalesceNodeDeltas<STREAM extends INodeStream>(
  pending: INodeDelta<STREAM> | undefined,
  publication: INodePublication<STREAM>,
  subscriber: INodeSubscriber<STREAM>,
): INodeDelta<STREAM> | undefined {
  const upserted = new Map<string, IEncodedResourceShape>();
  const deleted = new Map<string, IRef>();
  const coverage = new Map<string, INodeEvidence<STREAM>>();
  const oversized = () =>
    upserted.size + deleted.size + coverage.size > maxPendingEntries;
  const next = {
    delta: publication.delta,
    commandCoverage: selectNodeCommandCoverage(
      subscriber,
      publication.evidence,
    ),
  };
  for (const change of pending ? [pending, next] : [next]) {
    for (const ref of change.delta.deleted) {
      const key = rowKey(ref);
      upserted.delete(key);
      deleted.set(key, ref);
      if (oversized()) return;
    }
    for (const row of change.delta.upserted) {
      const key = rowKey(row);
      deleted.delete(key);
      upserted.set(key, row);
      if (oversized()) return;
    }
    for (const entry of change.commandCoverage) {
      const key = sessionSubmissionKey(entry);
      const previous = coverage.get(key);
      if (previous) {
        if (
          previous.commandName !== entry.commandName ||
          previous.nodeId !== entry.nodeId ||
          previous.nodeIndex !== entry.nodeIndex ||
          previous.pushIndex !== entry.pushIndex ||
          (previous.resolution &&
            entry.resolution &&
            !isEqual(previous.resolution, entry.resolution))
        ) {
          throw makeZerospinError('session-staged-coordinate-conflict');
        }
        if (previous.resolution) continue;
      }
      coverage.set(key, entry);
      if (oversized()) return;
    }
  }
  return {
    identity: publication.identity,
    state: publication.state,
    metadata: publication.metadata,
    nodeIndex: publication.nodeIndex,
    pushIndex: publication.pushIndex,
    outcomeIndex: publication.outcomeIndex,
    afterNodeIndex: pending?.afterNodeIndex ?? publication.afterNodeIndex,
    delta: { upserted: [...upserted.values()], deleted: [...deleted.values()] },
    commandCoverage: [...coverage.values()],
  };
}
