import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { and, eq, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { AggregateChain } from '../../AggregateChain/AggregateChain.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import {
  getAggregateVersionChain,
  getServiceVersionChain,
} from '../../ownerOperations/releaseRepoNamespaces.js';
import { getServiceChain } from '../../ServiceChain/getServiceChain.js';
import type { IAgentInstallation } from '../registerSystemSpec/recordAgentInstallations.js';
import { removalKey } from '../registerSystemSpec/recordAgentRetirements.js';
import { systemRepoDbConfig } from '../systemRepoDbConfig.js';

const {
  pendingAggregateAgentRetirements: aggregates,
  pendingServiceAgentRetirements: services,
} = systemRepoDbConfig.schema;

function aggregateRetirement(row: typeof aggregates.$inferSelect) {
  return and(
    eq(aggregates.aggregateName, row.aggregateName),
    eq(aggregates.aggregateId, row.aggregateId),
    eq(aggregates.aggregateVersion, row.aggregateVersion),
    eq(aggregates.agentName, row.agentName),
    eq(aggregates.agentVersion, row.agentVersion),
  );
}

function serviceRetirement(row: typeof services.$inferSelect) {
  return and(
    eq(services.serviceName, row.serviceName),
    eq(services.serviceVersion, row.serviceVersion),
    eq(services.agentName, row.agentName),
    eq(services.agentVersion, row.agentVersion),
  );
}

/** All predecessor subscriptions through this version can release their retained fanout cursors. */
export function acknowledgeAgentRetirements(
  tx: ITx<typeof systemRepoDbConfig>,
  installation: IAgentInstallation,
  throughVersion: number,
  kv: DurableObjectStorage['kv'],
) {
  if ('aggregateName' in installation) {
    tx.update(aggregates)
      .set({ admissionRetired: true })
      .where(
        and(
          eq(aggregates.aggregateName, installation.aggregateName),
          eq(aggregates.aggregateId, installation.aggregateId),
          eq(aggregates.agentName, installation.agentName),
          eq(aggregates.admissionRetired, false),
          lte(aggregates.agentVersion, throughVersion),
        ),
      )
      .run();
  } else {
    tx.update(services)
      .set({ admissionRetired: true })
      .where(
        and(
          eq(services.serviceName, installation.serviceName),
          eq(services.agentName, installation.agentName),
          eq(services.admissionRetired, false),
          lte(services.agentVersion, throughVersion),
        ),
      )
      .run();
  }
  const key = removalKey(installation);
  const removedVersion = kv.get<number>(key);
  if (removedVersion !== undefined && removedVersion <= throughVersion) {
    kv.delete(key);
  }
}

export function hasPendingAgentSubscriptionCleanup(
  db: IDb<typeof systemRepoDbConfig>,
) {
  return !!(
    db
      .select({ agentVersion: aggregates.agentVersion })
      .from(aggregates)
      .where(eq(aggregates.admissionRetired, true))
      .limit(1)
      .get() ||
    db
      .select({ agentVersion: services.agentVersion })
      .from(services)
      .where(eq(services.admissionRetired, true))
      .limit(1)
      .get()
  );
}

/*
 * An Agent removal must block late pushes even if its Node never wakes.
 * SystemRepo obtains that guarantee from each root Chain.
 *
 * 1. Find the highest version to retire at each address.
 * 2. Close admission through that version.
 * 3. Allow cleanup of the old subscriptions.
 */
export const retireAgentProducers = Effect.fn(
  'SystemRepo.retireAgentProducers',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  systemId: string;
  kv: DurableObjectStorage['kv'];
  system: ISystemSpec;
  recoveryRegistry: Pick<IRecoveryRegistry, 'commitWithRecovery'>;
}) {
  const { db, systemId, kv, system, recoveryRegistry } = props;

  // 1 — A later catalog can re-add the Agent before the removal is acknowledged.
  const removals = new Map<string, IAgentInstallation>();
  const pending = [
    ...db
      .select()
      .from(aggregates)
      .where(eq(aggregates.admissionRetired, false))
      .all(),
    ...db
      .select()
      .from(services)
      .where(eq(services.admissionRetired, false))
      .all(),
  ];
  for (const row of pending) {
    const key = removalKey(row);
    const selected =
      'aggregateName' in row
        ? system.aggregateAgents[row.aggregateName]?.[row.agentName]
        : system.serviceAgents[row.serviceName]?.[row.agentName];
    if (selected && kv.get<number>(key) !== row.agentVersion) continue;
    if ((removals.get(key)?.agentVersion ?? 0) < row.agentVersion) {
      removals.set(key, row);
    }
  }

  // 2 — Retiring a stalled replacement also blocks its predecessor.
  for (const row of removals.values()) {
    const { agentName, agentVersion } = row;
    const chain =
      'aggregateName' in row
        ? yield* AggregateChain.getRepo({
            key: {
              systemId,
              aggregateId: row.aggregateId,
              aggregateName: row.aggregateName,
            },
          })
        : yield* getServiceChain({
            key: { systemId, serviceName: row.serviceName },
          });
    yield* Effect.promise(() =>
      chain.retireAgentVersion({ agentName, agentVersion }),
    ).pipe(Effect.flatMap(readRpcEnvelope));

    // 3 — A lost reply retries retirement. Preserve any newer removal.
    yield* Effect.sync(() =>
      db.transaction(tx =>
        acknowledgeAgentRetirements(tx, row, agentVersion, kv),
      ),
    ).pipe(recoveryRegistry.commitWithRecovery);
  }
});

/*
 * Once admission closes, release each exact owner VersionChain cursor.
 * A failure leaves that row for recovery without delaying other removals.
 */
export const retireAgentSubscriptions = Effect.fn(
  'SystemRepo.retireAgentSubscriptions',
)(function* (db: IDb<typeof systemRepoDbConfig>, systemId: string) {
  const aggregateRows = db
    .select()
    .from(aggregates)
    .where(eq(aggregates.admissionRetired, true))
    .all();
  const serviceRows = db
    .select()
    .from(services)
    .where(eq(services.admissionRetired, true))
    .all();
  const removals = [
    ...aggregateRows.map(row =>
      Effect.gen(function* () {
        const {
          aggregateId,
          aggregateName,
          aggregateVersion,
          agentName,
          agentVersion,
        } = row;
        const chain = yield* getAggregateVersionChain({
          key: { systemId, aggregateId, aggregateName, aggregateVersion },
        });
        yield* Effect.promise(() =>
          chain.retireAgentSubscription({ agentName, agentVersion }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        db.delete(aggregates).where(aggregateRetirement(row)).run();
      }),
    ),
    ...serviceRows.map(row =>
      Effect.gen(function* () {
        const { serviceName, serviceVersion, agentName, agentVersion } = row;
        const chain = yield* getServiceVersionChain({
          key: { systemId, serviceName, serviceVersion },
        });
        yield* Effect.promise(() =>
          chain.retireAgentSubscription({ agentName, agentVersion }),
        ).pipe(Effect.flatMap(readRpcEnvelope));
        db.delete(services).where(serviceRetirement(row)).run();
      }),
    ),
  ];
  const exits = yield* Effect.forEach(removals, Effect.exit);
  const failure = exits.find(Exit.isFailure);
  if (failure) return yield* Effect.failCause(failure.cause);
});
