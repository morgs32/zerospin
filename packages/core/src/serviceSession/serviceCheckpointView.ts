import { sha256 } from '../utils/sha256.ts';

import type { IServiceCheckpoint } from './ServiceResourceChangesSchema.ts';

/** The public prefix lets a Node check the binding and checkpoint before installing a view token. */
export function serviceCheckpointView(
  binding: string,
  checkpoint: IServiceCheckpoint,
) {
  return (
    binding +
    sha256(
      JSON.stringify([
        binding,
        checkpoint.serviceIndex,
        checkpoint.dispositionChainHash,
      ]),
    )
  );
}

export function matchesServiceCheckpointView(
  view: string,
  checkpoint: IServiceCheckpoint,
  baseView = view,
) {
  return (
    view.slice(0, 128) ===
    serviceCheckpointView(baseView.slice(0, 64), checkpoint)
  );
}
