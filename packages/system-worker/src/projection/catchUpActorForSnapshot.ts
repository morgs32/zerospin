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
  return Effect.gen(function* () {
    yield* Effect.promise(props.initializeHistory).pipe(
      Effect.flatMap(readRpcEnvelope),
    );
    const head = yield* Effect.promise(() =>
      props.readPage({ afterIndex: 0, maxIndex: 0 }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    if (
      head.lastIndex < props.minimumIndex &&
      props.checkpoint() < props.minimumIndex
    ) {
      return yield* makeZerospinError('actor-initializing');
    }
    while (props.checkpoint() < head.lastIndex) {
      const afterIndex = props.checkpoint();
      const page = yield* Effect.promise(() =>
        props.readPage({
          afterIndex,
          maxIndex: Math.min(head.lastIndex, afterIndex + 64),
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      yield* props.publish(props.checkpoint());
      yield* props.apply(page.rows);
      if (props.checkpoint() <= afterIndex) {
        return yield* makeZerospinError('actor-initializing');
      }
    }
  });
}
