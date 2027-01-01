import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, type IZerospinErrorJson } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import * as Effect from 'effect/Effect';

/** Replay a fixed retained prefix without enrolling a continuing subscriber. */
export function catchUpActorForSnapshot<ROW, E, R>(props: {
  checkpoint(): number;
  minimumIndex: number;
  readPage(page: {
    afterIndex: number;
    maxIndex: number;
  }): Promise<
    IRpcEnvelope<
      { rows: readonly ROW[]; lastIndex: number },
      IZerospinErrorJson
    >
  >;
  initializeHistory(): Promise<IRpcEnvelope<void, IZerospinErrorJson>>;
  apply(rows: readonly ROW[]): Effect.Effect<unknown, E, R>;
  publish(index: number): Effect.Effect<void, E, R>;
}) {
  const {
    checkpoint,
    minimumIndex,
    readPage,
    initializeHistory,
    apply,
    publish,
  } = props;
  return Effect.gen(function* () {
    yield* Effect.promise(initializeHistory).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
    const head = yield* Effect.promise(() =>
      readPage({ afterIndex: 0, maxIndex: 0 }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (head.lastIndex < minimumIndex && checkpoint() < minimumIndex) {
      return yield* makeZerospinError('actor-initializing');
    }
    while (checkpoint() < head.lastIndex) {
      const afterIndex = checkpoint();
      const page = yield* Effect.promise(() =>
        readPage({
          afterIndex,
          maxIndex: Math.min(head.lastIndex, afterIndex + 64),
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      yield* publish(checkpoint());
      yield* apply(page.rows);
      if (checkpoint() <= afterIndex) {
        return yield* makeZerospinError('actor-initializing');
      }
    }
  });
}
