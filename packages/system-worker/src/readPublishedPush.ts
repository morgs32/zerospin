import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

/** A push cannot precede its own producer index. Scan only the compacted prefix. */
export const readPublishedPush = Effect.fn('readPublishedPush')(function* <
  COMMAND,
  E,
  R,
>(props: {
  pushIndex: number;
  compactedThroughIndex: number;
  matches: (command: COMMAND) => boolean;
  readPage: (page: {
    afterIndex: number;
    maxIndex: number;
  }) => Effect.Effect<
    { rows: readonly { row: COMMAND; index: number }[] },
    E,
    R
  >;
}) {
  const { pushIndex, compactedThroughIndex, matches, readPage } = props;
  let afterIndex = pushIndex - 1;
  while (afterIndex < compactedThroughIndex) {
    const { rows } = yield* readPage({
      afterIndex,
      maxIndex: compactedThroughIndex,
    });
    const found = rows.find(({ row }) => matches(row));
    if (found) return found.row;
    const last = rows.at(-1);
    if (!last || last.index <= afterIndex) break;
    afterIndex = last.index;
  }
  return yield* makeZerospinError('node-admission-checkpoint-invalid');
});
