import type { IDb, ITx } from '@zerospin/core/drizzle/types';
import type { ISystemSpec } from '@zerospin/core/system/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { and, eq, lte } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { AggregateChain } from '../../AggregateChain/AggregateChain.js';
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
  const retired =
    'aggregateName' in installation
      ? tx
          .update(aggregates)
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
          .returning()
          .all()
      : tx
          .update(services)
          .set({ admissionRetired: true })
          .where(
            and(
              eq(services.serviceName, installation.serviceName),
              eq(services.agentName, installation.agentName),
              eq(services.admissionRetired, false),
              lte(services.agentVersion, throughVersion),
            ),
          )
          .returning()
          .all();
  for (const row of retired) kv.delete(removalKey(row));
  return retired.length > 0;
}

export function hasPendingAgentRetirements(db: IDb<typeof systemRepoDbConfig>) {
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

export const retireAgentProducers = Effect.fn(
  'SystemRepo.retireAgentProducers',
)(function* (
  db: IDb<typeof systemRepoDbConfig>,
  systemId: string,
  kv: DurableObjectStorage['kv'],
  system: ISystemSpec,
) {
  for (const row of db
    .select()
    .from(aggregates)
    .where(eq(aggregates.admissionRetired, false))
    .all()) {
    const { aggregateId, aggregateName, agentName, agentVersion } = row;
    if (
      system.aggregateAgents[aggregateName]?.[agentName] &&
      !kv.get(removalKey(row))
    ) {
      continue;
    }
    const chain = yield* AggregateChain.getRepo({
      key: { systemId, aggregateId, aggregateName },
    });
    yield* Effect.promise(() =>
      chain.retireAgentVersion({
        agentName,
        agentVersion,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    db.transaction(tx =>
      acknowledgeAgentRetirements(tx, row, agentVersion, kv),
    );
  }
  for (const row of db
    .select()
    .from(services)
    .where(eq(services.admissionRetired, false))
    .all()) {
    const { serviceName, agentName, agentVersion } = row;
    if (
      system.serviceAgents[serviceName]?.[agentName] &&
      !kv.get(removalKey(row))
    ) {
      continue;
    }
    const chain = yield* getServiceChain({ key: { systemId, serviceName } });
    yield* Effect.promise(() =>
      chain.retireAgentVersion({
        agentName,
        agentVersion,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    db.transaction(tx =>
      acknowledgeAgentRetirements(tx, row, agentVersion, kv),
    );
  }
});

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
