import { isZerospinError, makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { maxPublicationPageSize as limit } from '../actorVersionHistory/actorPublication.js';
import {
  selectedCommand,
  type IActorRow,
} from '../actorVersionHistory/actorRows.js';

import type { IDelivery, ILive, IReplaying, IResume } from './types.js';

type ISession<K, C> = IDelivery<K, C> & { state: ILive | IReplaying };

function browserCommands<K, C>(
  props: ISession<K, C>,
  rows: readonly IActorRow[],
) {
  const { indexField, state, lock } = props;
  return rows.map(row => {
    const { ownerIndex, ...command } = selectedCommand(row, lock.modelNames);
    const resolution = row.commandResolution;
    const owns =
      resolution?.nodeId === state.nodeId &&
      resolution.sessionName === state.sessionName;
    return {
      ...command,
      [indexField]: ownerIndex,
      ...(owns
        ? {
            failure:
              resolution.outcome._tag === 'Failure'
                ? resolution.outcome.failure
                : null,
            pushIndex: resolution.pushIndex,
            ...(indexField === 'serviceIndex' && {
              outcome: resolution.outcome,
            }),
          }
        : {}),
    };
  });
}

const selectedPage = Effect.fn('ActorChain.selectedPage')(function* <K, C>({
  props,
  afterIndex,
  head,
}: {
  props: ISession<K, C>;
  afterIndex: number;
  head: { ownerIndex: number; dispositionChainHash: string };
}) {
  const { history, sourceKey, toRow } = props;
  const throughIndex = head.ownerIndex;
  const rows = (yield* history.readExposedCommands({
    sourceKey,
    afterIndex,
    throughIndex,
    limit,
  })).map(toRow);
  const last = rows.at(-1);
  if (
    !last ||
    (last.ownerIndex === throughIndex &&
      last.dispositionChainHash !== head.dispositionChainHash) ||
    rows.length > throughIndex - afterIndex ||
    rows.some((row, i) => row.ownerIndex !== afterIndex + i + 1)
  ) {
    return yield* makeZerospinError('session-replay-gap');
  }
  return browserCommands(props, rows);
});

export const replay = Effect.fn('ActorChain.replay')(function* <K, C>(
  props: IDelivery<K, C> & { state: IReplaying; resume: IResume },
) {
  const {
    history,
    sourceKey,
    resume,
    state,
    indexField,
    connection,
    authorize,
    isCurrent,
    commitWithRecovery,
  } = props;
  const head = history.readHead(sourceKey);
  if (!head) {
    return yield* makeZerospinError('actor-initial-checkpoint-missing');
  }
  const checkpoint = yield* history
    .getCheckpoint({ sourceKey, index: resume.ownerIndex })
    .pipe(
      Effect.catch(error =>
        isZerospinError(error) &&
        error.code === 'projection-history-checkpoint-invalid'
          ? Effect.succeed(null)
          : Effect.fail(error),
      ),
    );
  if (!isCurrent()) return;
  if (
    resume.ownerIndex > head.ownerIndex ||
    checkpoint?.dispositionChainHash !== resume.dispositionChainHash
  ) {
    yield* authorize();
    if (!isCurrent()) return;
    connection.send(
      JSON.stringify({
        type: 'state-required',
        reason: 'checkpoint-conflict',
        requested: {
          [indexField]: resume.ownerIndex,
          dispositionChainHash: resume.dispositionChainHash,
        },
        retainedDispositionChainHash: checkpoint?.dispositionChainHash ?? null,
        current: {
          [indexField]: head.ownerIndex,
          dispositionChainHash: head.dispositionChainHash,
        },
      }),
    );
    props.close(4003, 'state-required');
    return;
  }
  // Recover this Node's results from the prefix without applying its deltas twice.
  const owner = {
    sourceKey,
    nodeId: state.nodeId,
    sessionName: state.sessionName,
  };
  const prefix = { ...owner, throughIndex: resume.ownerIndex };
  const oldResolved = yield* history.getResolvedThrough(prefix);
  if (resume.outcomeIndex > oldResolved) {
    return yield* makeZerospinError('node-recovery-checkpoint-invalid');
  }
  const resolved =
    resume.ownerIndex === head.ownerIndex
      ? oldResolved
      : yield* history.getResolvedThrough({
          ...owner,
          throughIndex: head.ownerIndex,
        });
  let outcomeIndex = resume.outcomeIndex;
  while (outcomeIndex < oldResolved) {
    const rows = yield* history.readResolutions({
      ...prefix,
      afterPushIndex: outcomeIndex,
      limit,
    });
    const commands = browserCommands(props, rows.map(props.toRow)).map(
      command => ({ ...command, delta: { upserted: [], deleted: [] } }),
    );
    if (
      !commands.length ||
      commands.some((command, i) => command.pushIndex !== outcomeIndex + i + 1)
    ) {
      return yield* makeZerospinError('node-outcome-gap');
    }
    if (!isCurrent()) return;
    yield* authorize();
    if (!isCurrent()) return;
    connection.send(JSON.stringify({ type: 'commands', commands }));
    outcomeIndex += commands.length;
  }

  let afterIndex = resume.ownerIndex;
  while (afterIndex < head.ownerIndex) {
    const commands = yield* selectedPage({ props, afterIndex, head });
    for (const command of commands) {
      if (command.pushIndex === undefined) continue;
      if (command.pushIndex !== outcomeIndex + 1) {
        return yield* makeZerospinError('node-outcome-gap');
      }
      outcomeIndex++;
    }
    if (!isCurrent()) return;
    yield* authorize();
    if (!isCurrent()) return;
    connection.send(JSON.stringify({ type: 'commands', commands }));
    afterIndex += commands.length;
  }
  if (outcomeIndex !== resolved) {
    return yield* makeZerospinError('node-outcome-gap');
  }
  yield* authorize();
  if (!isCurrent()) return;
  // The alarm must see this socket as live at the captured head even if an
  // append and its recovery pass both finished during replay.
  yield* commitWithRecovery(
    Effect.sync(() => {
      if (!isCurrent()) return;
      connection.send(
        JSON.stringify({
          type: 'replay-complete',
          [indexField]: head.ownerIndex,
          dispositionChainHash: head.dispositionChainHash,
          outcomeIndex,
        }),
      );
      connection.setState({
        ...state,
        phase: 'live',
        deliveredThrough: head.ownerIndex,
        historyDeliveredThrough:
          props.deliverOriginalHistory === false
            ? null
            : (state.historyDeliveredThrough ?? null),
        admissionPushIndex: null,
      });
    }),
  );
});

const privatePage = Effect.fn('ActorChain.privatePage')(function* <K, C>({
  props,
  after,
  through,
}: {
  props: IDelivery<K, C>;
  after: number;
  through: number;
}) {
  const { history } = props;
  const count = Math.min(through - after, limit);
  let { commands } = yield* history.readPage({
    beforeActorCommandIndex: after + count + 1,
    limit: count,
  });
  // History reads newest first. A byte-limited page may omit the oldest
  // requested command; read that one directly so the cursor never skips it.
  if (commands.length < count && count > 1) {
    ({ commands } = yield* history.readPage({
      beforeActorCommandIndex: after + 2,
      limit: 1,
    }));
  }
  const ordered = [...commands].reverse();
  if (
    !ordered.length ||
    ordered.length > count ||
    ordered.some((row, i) => row.actorCommandIndex !== after + i + 1)
  ) {
    return yield* makeZerospinError('actor-command-history-gap');
  }
  return ordered;
});

export const flush = Effect.fn('ActorChain.flush')(function* <K, C>(
  props: IDelivery<K, C> & { state: ILive },
) {
  const { history, sourceKey, state, connection, authorize, isCurrent } = props;
  const { deliveredThrough } = state;
  // Service sockets may wake with a cursor from before history frames were retired.
  const historyDeliveredThrough =
    props.deliverOriginalHistory === false
      ? null
      : state.historyDeliveredThrough;
  // Capture both bounds before either page can cross an Archive RPC.
  const head = history.readHead(sourceKey);
  if (!head) {
    return yield* makeZerospinError('actor-initial-checkpoint-missing');
  }
  const tip = historyDeliveredThrough === null ? 0 : history.readTip();
  if (
    deliveredThrough > head.ownerIndex ||
    (historyDeliveredThrough !== null && historyDeliveredThrough > tip)
  ) {
    return yield* makeZerospinError('session-replay-cursor-invalid');
  }
  const commands =
    deliveredThrough < head.ownerIndex
      ? yield* selectedPage({ props, afterIndex: deliveredThrough, head })
      : [];
  const originals =
    historyDeliveredThrough !== null && historyDeliveredThrough < tip
      ? yield* privatePage({
          props,
          after: historyDeliveredThrough,
          through: tip,
        })
      : [];
  if ((!commands.length && !originals.length) || !isCurrent()) return;
  yield* authorize();
  const live = connection.state;
  if (!isCurrent() || live?.phase !== 'live') return;
  if (commands.length) {
    connection.send(JSON.stringify({ type: 'commands', commands }));
  }
  for (const command of originals) {
    connection.send(JSON.stringify({ type: 'historyCommand', command }));
  }
  connection.setState({
    ...live,
    deliveredThrough: deliveredThrough + commands.length,
    historyDeliveredThrough:
      originals.at(-1)?.actorCommandIndex ?? historyDeliveredThrough,
  });
});
