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
  const { state, lock } = props;
  return rows.map(row => {
    const { ownerIndex, ...command } = selectedCommand(row, lock.modelNames);
    const resolution = row.commandResolution;
    const owns =
      resolution?.nodeId === state.nodeId &&
      resolution.sessionName === state.sessionName;
    return {
      ...command,
      serviceIndex: ownerIndex,
      ...(owns
        ? {
            failure:
              resolution.outcome._tag === 'Failure'
                ? resolution.outcome.failure
                : null,
            pushIndex: resolution.pushIndex,
            outcome: resolution.outcome,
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
          serviceIndex: resume.ownerIndex,
          dispositionChainHash: resume.dispositionChainHash,
        },
        retainedDispositionChainHash: checkpoint?.dispositionChainHash ?? null,
        current: {
          serviceIndex: head.ownerIndex,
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
          serviceIndex: head.ownerIndex,
          dispositionChainHash: head.dispositionChainHash,
          outcomeIndex,
        }),
      );
      connection.setState({
        ...state,
        phase: 'live',
        deliveredThrough: head.ownerIndex,
        admissionPushIndex: null,
      });
    }),
  );
});

export const flush = Effect.fn('ActorChain.flush')(function* <K, C>(
  props: IDelivery<K, C> & { state: ILive },
) {
  const { history, sourceKey, state, connection, authorize, isCurrent } = props;
  const { deliveredThrough } = state;
  const head = history.readHead(sourceKey);
  if (!head) {
    return yield* makeZerospinError('actor-initial-checkpoint-missing');
  }
  if (deliveredThrough > head.ownerIndex) {
    return yield* makeZerospinError('session-replay-cursor-invalid');
  }
  if (deliveredThrough === head.ownerIndex) return;
  const commands = yield* selectedPage({
    props,
    afterIndex: deliveredThrough,
    head,
  });
  if (!isCurrent()) return;
  yield* authorize();
  const live = connection.state;
  if (!isCurrent() || live?.phase !== 'live') return;
  connection.send(JSON.stringify({ type: 'commands', commands }));
  connection.setState({
    ...live,
    deliveredThrough: deliveredThrough + commands.length,
  });
});
