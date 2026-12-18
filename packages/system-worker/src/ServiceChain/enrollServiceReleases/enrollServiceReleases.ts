import * as Effect from 'effect/Effect';

import { enrollRegisteredServiceReleases } from '../onRepoStartup/onRepoStartup.js';

/** Arm recovery before a warm Chain reserves newly registered branch history. */
export const enrollServiceReleases = Effect.fn(
  'ServiceChain.enrollServiceReleases',
)(function* (
  ...[db, key, recoveryRegistry, branchVersion]: Parameters<
    typeof enrollRegisteredServiceReleases
  >
) {
  yield* recoveryRegistry.hold('initializeServiceBranches');
  yield* enrollRegisteredServiceReleases(
    db,
    key,
    recoveryRegistry,
    branchVersion,
  );
});
