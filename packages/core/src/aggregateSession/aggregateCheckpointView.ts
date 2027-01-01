import { sha256 } from '../utils/sha256.ts';

import type { IAggregateCheckpoint } from './AggregateResourceChangesSchema.ts';

/** Tie a materialized Actor view to the exact end of an installed range. */
export function aggregateCheckpointView(
  binding: string,
  checkpoint: IAggregateCheckpoint,
) {
  const digest = sha256(
    JSON.stringify([
      binding,
      checkpoint.aggregateIndex,
      checkpoint.dispositionChainHash,
    ]),
  );
  return binding + digest;
}

export function matchesAggregateCheckpointView(
  view: string,
  checkpoint: IAggregateCheckpoint,
  baseView = view,
) {
  return view === aggregateCheckpointView(baseView.slice(0, 64), checkpoint);
}
