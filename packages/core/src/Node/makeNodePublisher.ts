import { makeZerospinError, prettyUnknownFailure } from '@zerospin/error';

import type { IActorDelta } from '../aggregateSession/types.ts';

import type { INodeOptimisticView } from './makeNodeOptimisticView.ts';
import type { makeNodeSubscriptions } from './makeNodeSubscriptions.ts';
import type { INodePublication, INodeStream } from './types.ts';

type IProgress<STREAM extends INodeStream> = Pick<
  STREAM['snapshot'],
  'metadata' | 'nodeIndex' | 'pushIndex' | 'outcomeIndex'
>;
type IView<STREAM extends INodeStream> = INodeOptimisticView<
  Extract<STREAM['command'], { nodeId: string }>
>;

/*
 * Only a materialized projection has a live tail. Before the first capture and
 * after invalidation the next snapshot rebuilds from the Node's durable facts.
 * Advance the visible cursor only after the projection transaction commits.
 */
export function makeNodePublisher<STREAM extends INodeStream>(props: {
  identity: STREAM['snapshot']['identity'];
  state(): STREAM['snapshot']['state'];
  subscriptions: Pick<
    ReturnType<typeof makeNodeSubscriptions<STREAM>>,
    'publish' | 'resnapshot'
  >;
  deferRecovery(failure: unknown): boolean;
}) {
  const { identity, state, subscriptions, deferRecovery } = props;
  let progress: IProgress<STREAM> | undefined;
  let failure: unknown = null;

  function project<A>(work: () => A): A {
    try {
      const result = work();
      failure = null;
      return result;
    } catch (error) {
      const hadProjection = progress !== undefined;
      progress = undefined;
      failure = error;
      const cause = makeZerospinError({
        code: 'node-optimistic-view-failed',
        cause: prettyUnknownFailure(error),
      });
      if (!deferRecovery(cause) && hadProjection) subscriptions.resnapshot();
      throw cause;
    }
  }

  function publish(
    next = progress,
    delta: IActorDelta = { upserted: [], deleted: [] },
    evidence: INodePublication<STREAM>['evidence'] = [],
  ) {
    if (!progress || !next) return;
    const afterNodeIndex = progress.nodeIndex;
    progress = next;
    subscriptions.publish({
      ...progress,
      identity,
      state: state(),
      afterNodeIndex,
      delta,
      evidence,
    });
  }

  return {
    get progress() {
      return progress;
    },
    get failure(): unknown {
      return failure;
    },
    reset() {
      progress = undefined;
      failure = null;
    },
    capture(
      captured: IProgress<STREAM>,
      snapshot: () => STREAM['snapshot']['resources'],
    ) {
      const rows = project(snapshot);
      progress = captured;
      return rows;
    },
    publish,
    retained(
      view: IView<STREAM>,
      evidence: INodePublication<STREAM>['evidence'][number],
      appended: boolean,
    ) {
      if (!progress) return;
      const { original } = evidence;
      const { nodeIndex, pushIndex } = original;
      if (!appended) {
        publish(progress, undefined, [evidence]);
        return;
      }
      const delta = project(() => view.append(original));
      publish({ ...progress, nodeIndex, pushIndex }, delta, [evidence]);
    },
    reconcile(
      view: IView<STREAM>,
      batch: {
        progress: IProgress<STREAM>;
        deltas: readonly IActorDelta[];
        evidence: INodePublication<STREAM>['evidence'];
      },
    ) {
      const { deltas, evidence, progress: next } = batch;
      const resolved = new Set(evidence.map(entry => entry.original.pushIndex));
      const delta = project(() => view.reconcile(deltas, resolved));
      publish(next, delta, evidence);
    },
  };
}
