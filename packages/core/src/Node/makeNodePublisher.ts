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
type IEvidence<STREAM extends INodeStream> =
  INodePublication<STREAM>['evidence'];

/*
 * Only a materialized projection has a live tail. The first capture builds it
 * from the Node's durable facts. Advance its cursor only after projection commit.
 */
export function makeNodePublisher<STREAM extends INodeStream>(props: {
  identity: STREAM['snapshot']['identity'];
  state(): STREAM['snapshot']['state'];
  subscriptions: Pick<
    ReturnType<typeof makeNodeSubscriptions<STREAM>>,
    'publish' | 'resnapshot'
  >;
  recover(): Promise<STREAM['snapshot']>;
}) {
  const { identity, state, subscriptions, recover } = props;
  let progress: IProgress<STREAM> | undefined;
  let failure: unknown = null;

  function publish(
    next = progress,
    delta: IActorDelta = { upserted: [], deleted: [] },
    evidence: IEvidence<STREAM> = [],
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

  async function advance(
    next: IProgress<STREAM>,
    evidence: IEvidence<STREAM>,
    project: () => IActorDelta,
  ) {
    let delta: IActorDelta;
    try {
      delta = project();
    } catch (error) {
      // The durable commit stands. Recover once under the same gate even if
      // every lease is busy. All leases need a snapshot across this missing delta.
      progress = undefined;
      failure = error;
      subscriptions.resnapshot();
      try {
        await recover();
      } catch (cause) {
        // Persistent replay errors block staging and fail snapshot delivery.
        // Only storage failures belong to connected baseline recovery.
        if (cause !== failure) throw cause;
      }
      return;
    }
    publish(next, delta, evidence);
  }

  function reconcile(
    view: IView<STREAM>,
    batch: {
      progress: IProgress<STREAM>;
      deltas: readonly IActorDelta[];
      evidence: IEvidence<STREAM>;
    },
  ) {
    const { deltas, evidence, progress: next } = batch;
    const resolved = new Set(evidence.map(entry => entry.original.pushIndex));
    return advance(next, evidence, () => view.reconcile(deltas, resolved));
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
    covers(checkpoint: IProgress<STREAM>) {
      return (
        progress?.nodeIndex === checkpoint.nodeIndex &&
        progress.metadata.nodeId === checkpoint.metadata.nodeId &&
        progress.metadata.dispositionChainHash ===
          checkpoint.metadata.dispositionChainHash
      );
    },
    capture(
      captured: IProgress<STREAM>,
      snapshot: () => STREAM['snapshot']['resources'],
    ) {
      try {
        const rows = snapshot();
        progress = captured;
        failure = null;
        return rows;
      } catch (error) {
        if (progress) subscriptions.resnapshot();
        progress = undefined;
        const cause = makeZerospinError({
          code: 'node-optimistic-view-failed',
          cause: prettyUnknownFailure(error),
        });
        failure = cause;
        throw cause;
      }
    },
    publish,
    setPushPaused(pushPaused: boolean) {
      if (progress) {
        publish({
          ...progress,
          metadata: { ...progress.metadata, pushPaused },
        });
      }
    },
    retained(
      view: IView<STREAM>,
      evidence: IEvidence<STREAM>[number],
      appended: boolean,
    ) {
      if (!progress) return;
      const { original } = evidence;
      if (!appended) {
        publish(progress, undefined, [evidence]);
        return;
      }
      const { nodeIndex, pushIndex } = original;
      return advance({ ...progress, nodeIndex, pushIndex }, [evidence], () =>
        view.append(original),
      );
    },
    admitted(
      view: IView<STREAM>,
      admission: {
        metadata: IProgress<STREAM>['metadata'];
        matched: IEvidence<STREAM>[number] | undefined;
        outcomeIndex: number | undefined;
      },
    ) {
      if (!progress) return;
      const {
        metadata,
        matched,
        outcomeIndex = progress.outcomeIndex,
      } = admission;
      const next = { ...progress, metadata, outcomeIndex };
      // An admission ID can join an earlier selected final without a new Node position.
      if (matched) {
        return reconcile(view, {
          progress: next,
          deltas: [],
          evidence: [matched],
        });
      }
      return publish(next);
    },
    reconcile,
  };
}
