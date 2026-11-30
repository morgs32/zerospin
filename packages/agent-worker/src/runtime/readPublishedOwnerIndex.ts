import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { IZerospinErrorJson } from '@zerospin/error';
import * as Effect from 'effect/Effect';

/** A due wake must observe selected changes through the owner's already published position. */
export const readPublishedOwnerIndex = Effect.fn(
  'AgentNode.readPublishedOwnerIndex',
)(function* <E, R>(
  acquireOwner: Effect.Effect<
    {
      getEvaluatedCommandPage(props: {
        afterIndex: number;
        maxIndex: number;
      }): PromiseLike<
        Parameters<
          typeof readRpcEnvelope<{ lastIndex: number }, IZerospinErrorJson>
        >[0]
      >;
    },
    E,
    R
  >,
) {
  const owner = yield* acquireOwner;
  const page = yield* Effect.promise(() =>
    owner.getEvaluatedCommandPage({ afterIndex: 0, maxIndex: 0 }),
  ).pipe(Effect.flatMap(readRpcEnvelope));
  return page.lastIndex;
});
