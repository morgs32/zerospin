import type { IDb } from '@zerospin/core/drizzle/types';
import { ensureZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { compactAggregateHistory } from '../compactAggregateHistory.js';
import { enrollAggregateRelease } from '../enrollAggregateRelease.js';

/** Reserve the retained suffix for each new branch and fix the prefix for each rebuild. */
export const enrollAggregateReleases = Effect.fn(
  'AggregateChain.enrollAggregateReleases',
)(function* (props: {
  db: IDb;
  listedReleases: { aggregateVersion: number }[];
  enrollment: { systemHash?: string };
  key: { systemId: string; aggregateId: string; aggregateName: string };
  recoveryRegistry: IRecoveryRegistry;
}) {
  const { db, key, recoveryRegistry, listedReleases, enrollment } = props;
  const system = yield* getSystemSpec(key.systemId);
  const releases = Object.values(
    system.aggregates[key.aggregateName]?.releases ?? {},
  );
  yield* Effect.try({
    try: () => {
      // Cold startup already installed this inventory before the explicit RPC.
      if (enrollment.systemHash === system.hash) return;
      db.transaction(tx => {
        const { commandProgress } = aggregateChainDbConfig.schema;
        tx.insert(commandProgress)
          .values({
            singleton: 1,
            aggregateName: key.aggregateName,
            admittedThroughIndex: 0,
            finalizedThroughIndex: 0,
            compactedThroughIndex: 0,
          })
          .onConflictDoNothing()
          .run();
        const progress = tx.select().from(commandProgress).get()!;
        for (const release of releases) {
          enrollAggregateRelease(tx, release, progress);
        }
        compactAggregateHistory(
          tx,
          releases.map(release => release.version),
        );
      });
      // The queue keeps this array by reference. Publish the new inventory synchronously
      // with enrollment so a concurrent acknowledgement sees the same compaction floor.
      listedReleases.splice(
        0,
        listedReleases.length,
        ...releases.map(release => ({ aggregateVersion: release.version })),
      );
      enrollment.systemHash = system.hash;
    },
    catch: error =>
      ensureZerospinError({
        code: 'aggregate-replay-enrollment-failed',
        error,
      }),
  }).pipe(recoveryRegistry.commitWithRecovery);
});
