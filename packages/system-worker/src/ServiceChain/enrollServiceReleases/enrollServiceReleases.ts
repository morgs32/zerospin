import * as Effect from 'effect/Effect';

import { enrollRegisteredServiceReleases } from '../onRepoStartup/onRepoStartup.js';

/** Arm recovery before a warm Chain reserves newly registered branch history. */
export const enrollServiceReleases = Effect.fn(
  'ServiceChain.enrollServiceReleases',
)(function* (props: Parameters<typeof enrollRegisteredServiceReleases>[0]) {
  const { db, key, recoveryRegistry, branchVersion } = props;
  yield* recoveryRegistry.hold('initializeServiceBranches');
  yield* enrollRegisteredServiceReleases({
    db,
    key,
    recoveryRegistry,
    branchVersion,
  });
});
