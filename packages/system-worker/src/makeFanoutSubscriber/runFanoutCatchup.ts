import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IFanoutSubscriberOptions } from './fanoutSubscriberOptions.js';

/**
 * The subscriber pulls through one inclusive boundary. Its owner commits
 * these pages through the same receive operation used by live delivery.
 *
 * 1. Resume from committed progress.
 * 2. Fix the destination and page toward it.
 * 3. Measure progress after the receiver commits.
 */
export const runFanoutCatchup = <
  NAME extends string,
  SOURCE_KEY extends Readonly<Record<string, string | number | undefined>>,
  KEY extends Readonly<Record<string, string | number | undefined>>,
  ROW,
  PAGE_ERROR,
  SUBSCRIBE_ERROR,
  RECEIVE_ERROR,
  REPO_ERROR,
  R,
>(
  props: IFanoutSubscriberOptions<
    NAME,
    SOURCE_KEY,
    KEY,
    ROW,
    PAGE_ERROR,
    SUBSCRIBE_ERROR,
    RECEIVE_ERROR,
    REPO_ERROR,
    R
  >,
  index?: number,
) =>
  Effect.gen(function* () {
    const { name, sourceKey, getRepo, getCurrentIndex, receive } = props;
    const currentIndex = Effect.try({
      try: getCurrentIndex,
      catch: error =>
        ensureZerospinError({
          code: 'fanout-subscriber-cursor-failed',
          error,
        }),
    });

    // 1 — A lost reply can leave this receiver ahead of the requested prefix.
    // It can return without opening a source capability.
    let cursor = yield* currentIndex;
    if (index !== undefined && cursor >= index) return;
    const openReplayPage = props.openReplayPage;
    const source =
      openReplayPage === undefined
        ? getRepo({ key: sourceKey }).pipe(
            Effect.flatMap(repo => Effect.promise(() => repo[name])),
          )
        : Effect.promise(openReplayPage);
    return yield* Effect.acquireUseRelease(
      source,
      queue =>
        Effect.gen(function* () {
          // 2 — Use the first observed tip only when the caller omitted a bound.
          // Later arrivals must never prolong startup.
          let destination = index;
          for (;;) {
            const requestedCursor = cursor;
            const delivery = yield* Effect.promise(() =>
              queue.getPage({
                afterIndex: cursor,
                ...(destination === undefined ? {} : { maxIndex: destination }),
              }),
            ).pipe(Effect.flatMap(envelope => readRpcEnvelope(envelope)));
            if (
              !Number.isSafeInteger(delivery.lastIndex) ||
              delivery.lastIndex < 0
            ) {
              return yield* Effect.fail(
                makeZerospinError({
                  code: 'fanout-catchup-tip-invalid',
                  message: 'The source returned an invalid deliverable tip',
                }),
              );
            }
            destination ??= delivery.lastIndex;
            // A concurrent push can commit while the source page is in flight.
            cursor = yield* currentIndex;
            if (cursor >= destination) return;
            if (delivery.rows.length === 0) {
              return yield* Effect.fail(
                makeZerospinError({
                  code: 'fanout-catchup-history-missing',
                  message: `Fanout history is unavailable after ${cursor} through ${destination}`,
                }),
              );
            }

            // 3 — A push may have raced the pull. Reread the durable cursor and
            // reject missing progress instead of requesting the same page again.
            yield* receive(delivery, 'pull');
            const committed = yield* currentIndex;
            if (committed >= destination) return;
            if (committed <= requestedCursor) {
              return yield* Effect.fail(
                makeZerospinError({
                  code: 'fanout-catchup-no-progress',
                  message: `Fanout receipt did not advance the committed cursor after ${cursor}`,
                }),
              );
            }
            cursor = committed;
          }
        }),
      queue => Effect.sync(() => queue[Symbol.dispose]?.()),
    );
  });
