import { AggregateExposedCommandSchema } from '@zerospin/core/aggregateSession/AggregateActorCommandSchema/AggregateActorCommandSchema';
import type { IAggregateExposedCommand } from '@zerospin/core/aggregateSession/types';
import type { IDb } from '@zerospin/core/drizzle/types';
import { sameSessionIdentity } from '@zerospin/core/identity/sameSessionIdentity';
import { makeZerospinError, mapParseError } from '@zerospin/error';
import { makeFn } from '@zerospin/logger';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import type { AggregateActorHistory } from '../../AggregateActorVersionChain/AggregateActorHistory.js';
import type { IAggregateProjectionKey } from '../../aggregateProjection/resolveAggregateProjectionView.js';

import {
  validateNodeReplayPrefix,
  validateOwnedCompletionIndex,
} from './validateNodeReplay.js';

const methodName = 'AggregateSessionChain.getBrowserCommands';

export type IAggregateBrowserReplayProps = {
  history: AggregateActorHistory;
  db: IDb;
  key: Extract<IAggregateProjectionKey, { actorName: string }>;
  afterAggregateIndex: number;
  definition?: {
    name: string;
    modelNames: readonly string[];
  } & (
    | {
        actorName: string;
        actorVersion: number;
        claims: Readonly<Record<string, unknown>>;
      }
    | { actorName?: never; actorVersion?: never; claims?: never }
  );
  nodeId?: string;
  afterPushIndex?: number;
  /** Bound recovery to the state captured by a snapshot, excluding later completions. */
  throughAggregateIndex?: number;
};

/** Execution replay cannot ask for private node recovery. */
export type IAggregateExecutionReplayProps = Omit<
  IAggregateBrowserReplayProps,
  'nodeId' | 'afterPushIndex'
> & { nodeId?: never; afterPushIndex?: never };

const validateReplayCursors = makeFn(
  'AggregateSessionChain.validateReplayCursors',
)(function* (props: IAggregateBrowserReplayProps) {
  const {
    afterAggregateIndex,
    throughAggregateIndex,
    nodeId,
    afterPushIndex,
    definition,
    key,
  } = props;

  // Private replay requires the Node, push cursor and admitted session together.
  if (
    !Number.isSafeInteger(afterAggregateIndex) ||
    afterAggregateIndex < 0 ||
    (throughAggregateIndex !== undefined &&
      (!Number.isSafeInteger(throughAggregateIndex) ||
        throughAggregateIndex < afterAggregateIndex)) ||
    ((nodeId !== undefined || afterPushIndex !== undefined) &&
      (nodeId === undefined ||
        afterPushIndex === undefined ||
        !Number.isSafeInteger(afterPushIndex) ||
        afterPushIndex < 0 ||
        definition === undefined))
  ) {
    return yield* Effect.fail(
      makeZerospinError({
        code: 'session-replay-cursor-invalid',
        message:
          'Replay requires nonnegative cursors and admitted node context',
      }),
    );
  }
  if (
    definition !== undefined &&
    (definition.actorName !== key.actorName ||
      definition.actorVersion !== key.actorVersion ||
      definition.claims === undefined)
  ) {
    return yield* makeZerospinError('node-recovery-caller-mismatch');
  }
});

/*
 * Merge newer public commands with any older private results still owed
 * to this Node. The two cursors advance independently.
 *
 * 1. Read bounded candidates from Aggregate Actor history.
 * 2. Check ownership and public continuity.
 * 3. Filter selected rows and private progress.
 * 4. Report the bounded tip separately from the page.
 */
function readBrowserCommandPage<E>(
  props: IAggregateBrowserReplayProps & {
    onOwnedCompletion: (props: {
      pushIndex: number;
      pushThrough: number;
    }) => Effect.Effect<void, E>;
  },
) {
  const onOwnedCompletion = props.onOwnedCompletion.bind(props);
  const { onOwnedCompletion: _onOwnedCompletion, ...replay } = props;
  const {
    key,
    afterAggregateIndex,
    afterPushIndex,
    nodeId,
    definition,
    throughAggregateIndex,
  } = replay;
  return makeFn('AggregateSessionChain.readBrowserCommandPage')(function* () {
    // 1 — Keep scanning past unowned results until the size limit or end of history.
    const outputs: IAggregateExposedCommand[] = [];
    let scannedThrough = 0;
    let aggregateThrough = afterAggregateIndex;
    let pushThrough = afterPushIndex ?? 0;
    let bytes = 0;
    let byteLimitReached = false;
    while (outputs.length < 64) {
      const rows = yield* props.history
        .readExposedCommands({
          afterAggregateIndex,
          throughAggregateIndex:
            throughAggregateIndex ?? props.history.readHead().aggregateIndex,
          ...(afterPushIndex === undefined ? {} : { afterPushIndex }),
          ...(nodeId === undefined ? {} : { nodeId }),
          afterScannedIndex: scannedThrough,
          limit: 64,
        })
        .pipe(
          mapParseError({
            code: 'session-replay-invalid',
            prefix: 'Invalid retained output',
          }),
        );
      for (const row of rows) {
        const rowBytes = new TextEncoder().encode(
          JSON.stringify(row),
        ).byteLength;
        if (outputs.length > 0 && bytes + rowBytes > 1024 * 1024) {
          byteLimitReached = true;
          break;
        }
        bytes += rowBytes;
        if (row.aggregateIndex === null) {
          return yield* Effect.fail(
            makeZerospinError({
              code: 'session-replay-invalid',
              message: 'Retained output is missing its execution position',
            }),
          );
        }
        scannedThrough = row.aggregateIndex;

        // 2 — Older rows are relevant only for this exact Node, session and claims.
        const resolution = row.commandResolution;
        const ownsCompletion =
          nodeId !== undefined &&
          definition !== undefined &&
          resolution !== null &&
          resolution.nodeId === nodeId &&
          resolution.sessionName === definition.name &&
          definition.actorName === key.actorName &&
          definition.actorVersion === key.actorVersion &&
          definition.claims !== undefined &&
          sameSessionIdentity(resolution.claims, definition.claims);
        if (row.aggregateIndex <= afterAggregateIndex && !ownsCompletion) {
          continue;
        }
        if (row.aggregateIndex > aggregateThrough) {
          if (row.aggregateIndex !== aggregateThrough + 1) {
            return yield* Effect.fail(
              makeZerospinError({
                code: 'session-replay-gap',
                message: 'Session replay has a gap',
              }),
            );
          }
          aggregateThrough = row.aggregateIndex;
        }
        const command = yield* Schema.decodeUnknownEffect(
          Schema.toType(AggregateExposedCommandSchema),
        )({
          aggregateIndex: row.aggregateIndex,
          dispositionChainHash: row.dispositionChainHash,
          id: row.id,
          commandName: row.commandName,
          delta: row.delta,
          failure: resolution?.failure ?? null,
        }).pipe(
          mapParseError({
            code: 'session-replay-invalid',
            prefix: 'Invalid retained output',
          }),
        );

        // 3 — A shared projection does not imply identical model or result visibility.
        const modelNames = definition?.modelNames;
        const delta = {
          upserted: command.delta.upserted.filter(
            resource =>
              modelNames === undefined ||
              modelNames.includes(resource.modelName),
          ),
          deleted: command.delta.deleted.filter(
            resource =>
              modelNames === undefined ||
              modelNames.includes(resource.modelName),
          ),
        };
        if (
          ownsCompletion &&
          resolution !== null &&
          resolution.pushIndex > pushThrough
        ) {
          yield* onOwnedCompletion({
            pushIndex: resolution.pushIndex,
            pushThrough,
          });
          pushThrough = resolution.pushIndex;
        }
        outputs.push({
          aggregateIndex: command.aggregateIndex,
          dispositionChainHash: command.dispositionChainHash,
          id: command.id,
          commandName: command.commandName,
          delta,
          failure: ownsCompletion ? command.failure : null,
          ...(ownsCompletion && { pushIndex: resolution.pushIndex }),
        });
        if (outputs.length === 64) {
          break;
        }
      }
      if (rows.length === 0 || byteLimitReached) {
        break;
      }
    }

    // 4 — A full page can end before the position captured for replay.
    return {
      commands: outputs,
      pushThrough,
      tip: Math.min(
        props.history.readHead().aggregateIndex,
        throughAggregateIndex ?? Number.MAX_SAFE_INTEGER,
      ),
    };
  })();
}

export const getExecutionBrowserCommands = makeFn(methodName)(function* (
  props: IAggregateExecutionReplayProps,
) {
  yield* validateReplayCursors(props);
  return yield* readBrowserCommandPage({
    ...props,
    onOwnedCompletion: () => Effect.void,
  });
});

export const readNodeBrowserCommandPage = makeFn(
  'AggregateSessionChain.readNodeBrowserCommandPage',
)(function* (props: IAggregateBrowserReplayProps) {
  yield* validateReplayCursors(props);
  return yield* readBrowserCommandPage({
    ...props,
    onOwnedCompletion: validateOwnedCompletionIndex,
  });
});

const getNodeRecoveryBrowserCommands = makeFn(methodName)(function* (
  props: IAggregateBrowserReplayProps,
) {
  yield* validateReplayCursors(props);
  yield* validateNodeReplayPrefix(props);
  return yield* readNodeBrowserCommandPage(props);
});

/** The RPC request mode selects the precise production procedure and error union. */
export function getBrowserCommands(
  props: IAggregateExecutionReplayProps,
): ReturnType<typeof getExecutionBrowserCommands>;
export function getBrowserCommands(
  props: IAggregateBrowserReplayProps,
): ReturnType<typeof getNodeRecoveryBrowserCommands>;
export function getBrowserCommands(props: IAggregateBrowserReplayProps) {
  const { nodeId, afterPushIndex, ...execution } = props;
  if (nodeId !== undefined || afterPushIndex !== undefined) {
    return getNodeRecoveryBrowserCommands(props);
  }
  return getExecutionBrowserCommands(execution);
}

Object.defineProperty(getBrowserCommands, 'name', { value: methodName });
