import type { IDb } from '@zerospin/core/drizzle/types';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { and, eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { AggregateChain } from '../../AggregateChain/AggregateChain.js';
import {
  getAggregateVersionChain,
  getServiceVersionChain,
} from '../../ownerOperations/releaseRepoNamespaces.js';
import { getServiceChain } from '../../ServiceChain/getServiceChain.js';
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

export function hasPendingAgentRetirements(db: IDb<typeof systemRepoDbConfig>) {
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

export const retireAgentProducers = Effect.fn(
  'SystemRepo.retireAgentProducers',
)(function* (db: IDb<typeof systemRepoDbConfig>, systemId: string) {
  for (const row of db
    .select()
    .from(aggregates)
    .where(eq(aggregates.admissionRetired, false))
    .all()) {
    const { aggregateId, aggregateName, agentName, agentVersion } = row;
    const chain = yield* AggregateChain.getRepo({
      key: { systemId, aggregateId, aggregateName },
    });
    yield* Effect.promise(() =>
      chain.transitionAgentNodeProducer({
        agentName,
        agentVersion,
        active: false,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    db.update(aggregates)
      .set({ admissionRetired: true })
      .where(aggregateRetirement(row))
      .run();
  }
  for (const row of db
    .select()
    .from(services)
    .where(eq(services.admissionRetired, false))
    .all()) {
    const { serviceName, agentName, agentVersion } = row;
    const chain = yield* getServiceChain({ key: { systemId, serviceName } });
    yield* Effect.promise(() =>
      chain.transitionAgentNodeProducer({
        agentName,
        agentVersion,
        active: false,
      }),
    ).pipe(Effect.flatMap(readRpcEnvelope));
    db.update(services)
      .set({ admissionRetired: true })
      .where(serviceRetirement(row))
      .run();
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
