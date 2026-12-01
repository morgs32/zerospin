import type { IDb } from '@zerospin/core/drizzle/types';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import { and, eq, isNotNull, notInArray } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { compactServiceHistory } from '../compactServiceHistory.js';
import { serviceChainDbConfig } from '../serviceChainDbConfig.js';

/** Newly registered executors subscribe from the retained beginning; existing cursors keep their position. */
export const enrollRegisteredServiceReleases = Effect.fn(
  'ServiceChain.enrollRegisteredServiceReleases',
)(function* (
  db: IDb,
  key: { systemId: string; serviceName: string },
  branchVersion?: number,
) {
  const spec = yield* getSystemSpec(key.systemId);
  if (
    branchVersion !== undefined &&
    spec.services[key.serviceName]?.releases[branchVersion]?.branchFrom ===
      undefined
  ) {
    return yield* makeZerospinError('service-branch-predecessor-missing');
  }
  const releases = Object.values(
    spec.services[key.serviceName]?.releases ?? {},
  );
  return yield* Effect.try({
    try: () =>
      db.transaction(tx => {
        const { admissionPosition, finalizedPosition, replaySubscribers } =
          serviceChainDbConfig.schema;
        const admittedThroughIndex =
          tx.select().from(admissionPosition).get()?.lastIndex ?? 0;
        const compactedThroughIndex =
          tx.select().from(finalizedPosition).get()?.compactedThroughIndex ?? 0;
        tx.update(replaySubscribers)
          .set({ listed: false })
          .where(
            and(
              eq(replaySubscribers.listed, true),
              notInArray(
                replaySubscribers.serviceVersion,
                releases.map(release => release.version),
              ),
            ),
          )
          .run();
        for (const release of releases) {
          tx.insert(replaySubscribers)
            .values({
              serviceVersion: release.version,
              listed: true,
              acknowledgedServiceIndex: 0,
              initializationThroughIndex:
                release.rebuildFrom === undefined ? 0 : admittedThroughIndex,
              pendingBranchFloor:
                release.branchFrom === undefined ? null : compactedThroughIndex,
            })
            .onConflictDoUpdate({
              target: replaySubscribers.serviceVersion,
              set: { listed: true },
              setWhere: eq(replaySubscribers.listed, false),
            })
            .run();
        }
        compactServiceHistory(tx);
        return tx
          .select()
          .from(replaySubscribers)
          .where(
            and(
              eq(replaySubscribers.listed, true),
              isNotNull(replaySubscribers.pendingBranchFloor),
            ),
          )
          .all();
      }),
    catch: error =>
      ensureZerospinError({ code: 'service-replay-enrollment-failed', error }),
  });
});

export const onRepoStartup = Effect.fn('ServiceChain.onRepoStartup')(
  function* (props: {
    db: IDb;
    key: { systemId: string; serviceName: string };
    recoveryRegistry: IRecoveryRegistry;
  }) {
    const { key, recoveryRegistry, db } = props;
    yield* recoveryRegistry.hold('executeCommandOutbox');
    yield* recoveryRegistry.hold('replayCommandsFanout');
    db.insert(serviceChainDbConfig.schema.finalizedPosition)
      .values({ singleton: 1, lastIndex: 0, compactedThroughIndex: 0 })
      .onConflictDoNothing()
      .run();
    // Arm recovery before enrollment can leave durable work behind.
    yield* recoveryRegistry.hold('initializeServiceBranches');
    const pending = yield* enrollRegisteredServiceReleases(db, key);
    if (pending.length === 0) {
      yield* recoveryRegistry.release('initializeServiceBranches');
    }
  },
);
