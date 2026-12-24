import type { IDb } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { getAggregateAgentRepo } from '../../AggregateAgentRepo/getAggregateAgentRepo.js';
import { AggregateChain } from '../../AggregateChain/AggregateChain.js';
import type { IRecoveryRegistry } from '../../makeRecoveryRegistry/makeRecoveryRegistry.js';
import {
  getAggregateVersionChain,
  getServiceVersionChain,
} from '../../ownerOperations/releaseRepoNamespaces.js';
import { getServiceAgentRepo } from '../../ServiceAgentRepo/getServiceAgentRepo.js';
import { getServiceChain } from '../../ServiceChain/getServiceChain.js';
import { removalKey } from '../registerSystemSpec/recordAgentRetirements.js';
import { requireCurrentSystemSpec } from '../requireAcceptedSystemSpec.js';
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

export function hasPendingAgentSubscriptionCleanup(
  db: IDb<typeof systemRepoDbConfig>,
) {
  return !!(
    db
      .select({ agentVersion: aggregates.agentVersion })
      .from(aggregates)
      .limit(1)
      .get() ||
    db
      .select({ agentVersion: services.agentVersion })
      .from(services)
      .limit(1)
      .get()
  );
}

type IRetirement =
  | typeof aggregates.$inferSelect
  | typeof services.$inferSelect;

/*
 * The removal marker names the highest version to fence at this address.
 * Each outgoing installation has its own subscription row, including
 * replacements that must keep their admission grant until activation.
 */
function needsRemoval(kv: DurableObjectStorage['kv'], row: IRetirement) {
  return kv.get<number>(removalKey(row)) === row.agentVersion;
}

type IRemovalContext = {
  db: IDb<typeof systemRepoDbConfig>;
  systemId: string;
  system: ISystemSpec;
};

function aggregateAgentRemoval(
  props: IRemovalContext & { row: typeof aggregates.$inferSelect },
) {
  const { systemId, system, row, db } = props;
  const { aggregateName, aggregateId, agentName } = row;
  const key = { systemId, aggregateName, aggregateId };
  return {
    chain: AggregateChain.getRepo({ key }),
    abandonedRepo: system.aggregateAgents[aggregateName]?.[agentName]
      ? null
      : getAggregateAgentRepo({ key: { ...key, agentName } }),
    recordRetirement: () =>
      db
        .update(aggregates)
        .set({ admissionRetired: true })
        .where(aggregateRetirement(row))
        .run(),
  };
}

function serviceAgentRemoval(
  props: IRemovalContext & { row: typeof services.$inferSelect },
) {
  const { systemId, system, row, db } = props;
  const { serviceName, agentName } = row;
  const key = { systemId, serviceName };
  return {
    chain: getServiceChain({ key }),
    abandonedRepo: system.serviceAgents[serviceName]?.[agentName]
      ? null
      : getServiceAgentRepo({ key: { ...key, agentName } }),
    recordRetirement: () =>
      db
        .update(services)
        .set({ admissionRetired: true })
        .where(serviceRetirement(row))
        .run(),
  };
}

/*
 * SystemRepo waits for the removal acknowledgements before reporting readiness.
 *
 * 1. Find the last removed version at each address.
 * 2. Close admission through that version, including delayed activation.
 * 3. Clear the idle AgentRepo unless a replacement owns the address.
 * 4. Release the exact subscription row for background retirement.
 */
export const retireAgentProducers = Effect.fn(
  'SystemRepo.retireAgentProducers',
)(function* (
  props: IRemovalContext & {
    kv: DurableObjectStorage['kv'];
    recoveryRegistry: Pick<IRecoveryRegistry, 'commitWithRecovery'>;
  },
) {
  const { db, systemId, kv, system, recoveryRegistry } = props;
  const checkCurrentSelection = requireCurrentSystemSpec(db, system.hash);

  // 1 — A later removal can subsume a stalled removal at the same address.
  const pending = [
    ...db.select().from(aggregates).all(),
    ...db.select().from(services).all(),
  ];
  for (const row of pending) {
    if (!needsRemoval(kv, row)) continue;
    const { agentName, agentVersion } = row;
    const removal =
      'aggregateName' in row
        ? aggregateAgentRemoval({ systemId, system, db, row })
        : serviceAgentRemoval({ systemId, system, db, row });

    // 2 — Persist the Chain acknowledgement before contacting the AgentRepo.
    if (!row.admissionRetired) {
      const chain = yield* removal.chain;
      yield* Effect.promise(() =>
        chain.retireAgentVersion({ agentName, agentVersion }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
      yield* checkCurrentSelection;
      removal.recordRetirement();
    }

    // 3 — A successor discards the previous installation before importing.
    if (removal.abandonedRepo) {
      const repo = yield* removal.abandonedRepo;
      yield* checkCurrentSelection;
      yield* Effect.promise(() =>
        repo.initialize({
          expectedBinding: null,
          removedAgentVersion: agentVersion,
        }),
      ).pipe(Effect.flatMap(readRpcEnvelope));
    }

    // 4 — A delayed acknowledgement must leave a newer removal pending.
    yield* Effect.gen(function* () {
      yield* checkCurrentSelection;
      if (needsRemoval(kv, row)) kv.delete(removalKey(row));
    }).pipe(recoveryRegistry.commitWithRecovery);
  }
});

/*
 * Replacement ends the old subscription independently of import and activation.
 * A removal keeps its row until both the Chain and the AgentRepo acknowledge.
 */
export const retireAgentSubscriptions = Effect.fn(
  'SystemRepo.retireAgentSubscriptions',
)(function* (props: {
  db: IDb<typeof systemRepoDbConfig>;
  systemId: string;
  kv: DurableObjectStorage['kv'];
}) {
  const { db, systemId, kv } = props;
  const ready = (row: IRetirement) => !needsRemoval(kv, row);
  const aggregateRows = db.select().from(aggregates).all().filter(ready);
  const serviceRows = db.select().from(services).all().filter(ready);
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
