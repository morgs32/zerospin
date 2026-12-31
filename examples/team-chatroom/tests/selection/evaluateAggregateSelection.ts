import * as Effect from 'effect/Effect';

/* oxlint-disable-next-line eslint/no-restricted-imports -- Exercise the real Chain admission before explicitly replaying into one test release. */
import { admitAggregateSelectionBatch } from '../../../../packages/system-worker/src/ServiceChain/admitAggregateSelection.ts';

import type { selectionExecution } from './selectionExecution.ts';

export const evaluateAggregateSelectionBatch = Effect.fn(
  'test.evaluateAggregateSelectionBatch',
)(function* (
  props: Parameters<typeof admitAggregateSelectionBatch>[0] &
    Pick<ReturnType<typeof selectionExecution>, 'executeCommandOutbox'>,
) {
  const { executeCommandOutbox, ...request } = props;
  const assignments = yield* admitAggregateSelectionBatch(request);
  for (const { destinationIndex } of assignments) {
    yield* executeCommandOutbox.drain(destinationIndex);
  }
  return assignments;
});
