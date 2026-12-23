import { makeZerospinError } from '@zerospin/error';
import { makeAbbreviationIdSchema } from '@zerospin/shapes';
import * as Schema from 'effect/Schema';

import { ActorCommandSchema } from '../contracts/CommandSchema.ts';

import { assertSameNodeCommand } from './assertSameNodeCommand.ts';
import { sessionSubmissionKey } from './sessionSubmissionKey.ts';
import type {
  INodeEvidence,
  INodePublication,
  INodeStream,
  INodeSubscriber,
} from './types.ts';

export const NodeRetentionSchema = Schema.Struct({
  sessionId: makeAbbreviationIdSchema('sesn'),
  sessionIndex: ActorCommandSchema.fields.pushIndex,
  nodeId: ActorCommandSchema.fields.nodeId,
  nodeIndex: ActorCommandSchema.fields.pushIndex,
  pushIndex: ActorCommandSchema.fields.pushIndex,
});
export type INodeRetention = typeof NodeRetentionSchema.Type;

/** Allocation fields are either unknown to this holder or known together. */
export const NodeCommandAllocationSchema = Schema.Union([
  Schema.Struct({
    id: Schema.Null,
    nodeId: Schema.Null,
    nodeIndex: Schema.Null,
    pushIndex: Schema.Null,
  }),
  Schema.Struct({
    id: Schema.NullOr(ActorCommandSchema.fields.id),
    nodeId: NodeRetentionSchema.fields.nodeId,
    nodeIndex: NodeRetentionSchema.fields.nodeIndex,
    pushIndex: NodeRetentionSchema.fields.pushIndex,
  }),
]);

/** Missing retention cannot carry final resolution evidence. */
export const makeNodeCommandCoverageSchema = <RESOLUTION extends Schema.Top>(
  resolution: RESOLUTION,
) => {
  const fields = {
    sessionId: NodeRetentionSchema.fields.sessionId,
    sessionIndex: NodeRetentionSchema.fields.sessionIndex,
    commandName: ActorCommandSchema.fields.commandName,
  };
  return Schema.Union([
    Schema.Struct({
      ...fields,
      nodeId: Schema.Null,
      nodeIndex: Schema.Null,
      pushIndex: Schema.Null,
      resolution: Schema.Null,
    }),
    Schema.Struct({
      ...fields,
      nodeId: NodeRetentionSchema.fields.nodeId,
      nodeIndex: NodeRetentionSchema.fields.nodeIndex,
      pushIndex: NodeRetentionSchema.fields.pushIndex,
      resolution: Schema.NullOr(resolution),
    }),
  ]);
};
export type INodeCommandCoverage<RESOLUTION> = ReturnType<
  typeof makeNodeCommandCoverageSchema<Schema.Schema<RESOLUTION>>
>['Type'];

/**
 * outcomeIndex covers the contiguous resolved pushes. The very next push
 * is the first gap, while later pushes may already have individual finals.
 */
export function matchesOutcomePrefix(props: {
  pushIndex: number;
  outcomeIndex: number;
  resolved: boolean;
}) {
  const { pushIndex, outcomeIndex, resolved } = props;
  if (pushIndex <= outcomeIndex) return resolved;
  if (pushIndex === outcomeIndex + 1) return !resolved;
  return true;
}

/** The Node compares complete retained originals during capture. Require even absent inputs to be accounted for. */
export function assertRequestedCoverage(
  requests: readonly INodeStream['command'][],
  coverage: readonly INodeCommandCoverage<unknown>[],
) {
  const missing = new Map(
    requests.map(command => [sessionSubmissionKey(command), command]),
  );
  if (missing.size !== requests.length) {
    throw makeZerospinError('node-snapshot-pending-ids-invalid');
  }
  for (const entry of coverage) {
    const key = sessionSubmissionKey(entry);
    if (missing.get(key)?.commandName !== entry.commandName) {
      throw makeZerospinError('session-snapshot-pending-partition-invalid');
    }
    missing.delete(key);
  }
  if (missing.size) {
    throw makeZerospinError('session-snapshot-pending-partition-invalid');
  }
}

/** A journal can outlive its Session. A matching key alone cannot authorize another Session's evidence. */
export function* selectNodeCommandCoverage<STREAM extends INodeStream>(
  subscriber: INodeSubscriber<STREAM>,
  evidence: INodePublication<STREAM>['evidence'],
): Generator<INodeEvidence<STREAM>> {
  if (!evidence.length) return;
  const requests = new Map(
    subscriber
      .requests()
      .map(command => [sessionSubmissionKey(command), command]),
  );
  for (const { original, resolution } of evidence) {
    const requested = requests.get(sessionSubmissionKey(original));
    if (requested) assertSameNodeCommand(original, requested);
    else if (original.sessionId !== subscriber.sessionId) continue;
    const {
      sessionId,
      sessionIndex,
      commandName,
      nodeId,
      nodeIndex,
      pushIndex,
    } = original;
    yield {
      sessionId,
      sessionIndex,
      commandName,
      nodeId,
      nodeIndex,
      pushIndex,
      resolution,
    };
  }
}
