import type { IDb } from '@zerospin/core/drizzle/types';
import { ensureZerospinError, makeZerospinError } from '@zerospin/error';
import { inArray, isNotNull, ne, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';

import { getSystemSpec } from '../../getSystemSpec/getSystemSpec.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import { getEmittingSystemSpec } from '../../ownerOperations/getEmittingSystemSpec.js';
import { compactServiceHistory } from '../compactServiceHistory.js';
import { serviceChainDbConfig } from '../serviceChainDbConfig.js';

/** Newly registered executors subscribe from the retained beginning; existing cursors keep their position. */
export const enrollRegisteredServiceReleases = Effect.fn(
  'ServiceChain.enrollRegisteredServiceReleases',
)(function* (props: {
  db: IDb;
  key: { systemId: string; serviceName: string };
  recoveryRegistry: IRecoveryRegistry;
  branchVersion?: number | undefined;
}) {
  const { db, key, recoveryRegistry, branchVersion } = props;
  const { systemId, serviceName } = key;
  const spec =
    branchVersion === undefined
      ? yield* getSystemSpec(systemId)
      : yield* getEmittingSystemSpec({
          serviceName,
          serviceVersion: branchVersion,
        });
  const registry = spec.services[serviceName]?.releases ?? {};
  const branch =
    branchVersion === undefined ? undefined : registry[branchVersion];
  if (branchVersion !== undefined && branch?.branchFrom === undefined) {
    return yield* makeZerospinError('service-branch-predecessor-missing');
  }
  const releases = branch === undefined ? Object.values(registry) : [branch];
  const pending = yield* Effect.try({
    try: () =>
      db.transaction(tx => {
        const { admissionPosition, finalizedPosition, replaySubscribers } =
          serviceChainDbConfig.schema;
        const admittedThroughIndex =
          tx.select().from(admissionPosition).get()?.lastIndex ?? 0;
        const compactedThroughIndex =
          tx.select().from(finalizedPosition).get()?.compactedThroughIndex ?? 0;
        // An addressed branch reserves its suffix without changing the active replay inventory.
        if (branch === undefined) {
          const listed = inArray(
            replaySubscribers.serviceVersion,
            releases.map(release => release.version),
          );
          tx.update(replaySubscribers)
            .set({ listed })
            .where(ne(replaySubscribers.listed, sql`(${listed})`))
            .run();
        }
        for (const release of releases) {
          tx.insert(replaySubscribers)
            .values({
              serviceVersion: release.version,
              listed: branch === undefined,
              acknowledgedServiceIndex: 0,
              initializationThroughIndex:
                release.rebuildFrom === undefined ? 0 : admittedThroughIndex,
              pendingBranchFloor:
                release.branchFrom === undefined ? null : compactedThroughIndex,
            })
            .onConflictDoNothing()
            .run();
        }
        compactServiceHistory(tx);
        return tx
          .select()
          .from(replaySubscribers)
          .where(isNotNull(replaySubscribers.pendingBranchFloor))
          .all();
      }),
    catch: error =>
      ensureZerospinError({ code: 'service-replay-enrollment-failed', error }),
  });
  // A sweep can release the prior hold while the catalog lookup is in flight.
  if (pending.length > 0) {
    yield* recoveryRegistry.hold('initializeServiceBranches');
  }
  return pending;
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
    const pending = yield* enrollRegisteredServiceReleases({
      db,
      key,
      recoveryRegistry,
    });
    if (pending.length === 0) {
      yield* recoveryRegistry.release('initializeServiceBranches');
    }
  },
);
