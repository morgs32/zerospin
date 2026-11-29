import { makeZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

/** A covered position needs only an acknowledgement. A gap cannot advance the producer. */
export const isNextNodePushIndex = Effect.fn('isNextNodePushIndex')(function* (
  lastPushIndex: number,
  pushIndex: number,
) {
  if (pushIndex <= lastPushIndex) return false;
  const expectedPushIndex = lastPushIndex + 1;
  if (pushIndex !== expectedPushIndex) {
    return yield* makeZerospinError({
      code: 'node-admission-index-mismatch',
      message: 'Command skips the next producer position',
      extra: { expectedPushIndex, pushIndex },
    });
  }
  return true;
});
