import type { IDb } from '@zerospin/core/drizzle/types';
import { ensureZerospinError } from '@zerospin/error';
import * as Effect from 'effect/Effect';

import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { readExecutingSystemSpec } from '../../workerConfiguration/workerConfiguration.js';
import { aggregateChainDbConfig } from '../aggregateChainDbConfig.js';
import { compactAggregateHistory } from '../compactAggregateHistory.js';

/** Reserve the retained suffix for each new branch and fix the prefix for each rebuild. */
export const onRepoStartup = Effect.fn('AggregateChain.onRepoStartup')(
  function* (props: {
    db: IDb;
    key: { systemId: string; aggregateId: string; aggregateName: string };
    recoveryRegistry: IRecoveryRegistry;
  }) {
    const { db, key, recoveryRegistry } = props;
    const system = readExecutingSystemSpec();
    const releases = Object.values(
      system.aggregates[key.aggregateName]?.releases ?? {},
    );
    yield* recoveryRegistry.hold('finalizeCommandOutbox');
    yield* recoveryRegistry.hold('replayCommandsFanout');
    yield* recoveryRegistry.hold('initializeAggregateBranches');
    yield* Effect.try({
      try: () =>
        db.transaction(tx => {
          const { commandProgress, replaySubscribers } =
            aggregateChainDbConfig.schema;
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
          const { admittedThroughIndex, compactedThroughIndex } = tx
            .select()
            .from(commandProgress)
            .get()!;
          for (const release of releases) {
            tx.insert(replaySubscribers)
              .values({
                aggregateVersion: release.version,
                acknowledgedAggregateIndex: 0,
                branchFrom: release.branchFrom ?? null,
                rebuildFrom: release.rebuildFrom ?? null,
                initializationThroughIndex:
                  release.rebuildFrom === undefined ? 0 : admittedThroughIndex,
                pendingBranchFloor:
                  release.branchFrom === undefined
                    ? null
                    : compactedThroughIndex,
              })
              .onConflictDoNothing()
              .run();
          }
          compactAggregateHistory(
            tx,
            releases.map(release => release.version),
          );
        }),
      catch: error =>
        ensureZerospinError({
          code: 'aggregate-replay-enrollment-failed',
          error,
        }),
    });
  },
);
