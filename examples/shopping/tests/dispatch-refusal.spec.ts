import { assert, expect, it } from '@effect/vitest';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeProvisionedInMemorySqljsDb } from '@zerospin/core/drizzle/make/makeProvisionedInMemorySqljsDb/makeProvisionedInMemorySqljsDb';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { emptyTelemetryBatch } from '@zerospin/logger';
import { finalizeCommand } from '@zerospin/owner-release-worker/AggregateVersionRepo/finalizeCommand/finalizeCommand';
import { executeCommand } from '@zerospin/owner-release-worker/ServiceVersionRepo/executeCommand/executeCommand';
import {
  admitDirectAggregateCommandTx,
  aggregateChainDbConfig,
  aggregateVersionRepoDbConfig,
  recordOriginalCommandOutcomeTx as recordAggregateOutcome,
} from '@zerospin/system-worker/nativeAggregateSystem';
import { AggregateChains } from '@zerospin/system-worker/repoServices/AggregateChains';
import { AggregateVersionChains } from '@zerospin/system-worker/repoServices/AggregateVersionChains';
import { ServiceChains } from '@zerospin/system-worker/repoServices/ServiceChains';
import { ServiceVersionChains } from '@zerospin/system-worker/repoServices/ServiceVersionChains';
import { serviceVersionRepoDbConfig } from '@zerospin/system-worker/ServiceVersionRepo/serviceVersionRepoDbConfig';
import * as Effect from 'effect/Effect';
import { identity } from 'effect/Function';
import * as Layer from 'effect/Layer';
import * as Semaphore from 'effect/Semaphore';
import { afterAll, describe, vi } from 'vitest';

import { readAggregateCommand } from '../../../packages/system-worker/src/AggregateChain/readAggregateCommand.ts';
import {
  makeCommandDeliveryQueue,
  type ICommandDelivery,
} from '../../../packages/system-worker/src/commandOperations/makeCommandDeliveryQueue.ts';
import { restoreSettlementRow } from '../../../packages/system-worker/src/commandOperations/settlementStorage.ts';
import { admitDirectServiceCommandTx } from '../../../packages/system-worker/src/ServiceChain/admitDirectServiceCommandTx.ts';
import { readServiceCommand } from '../../../packages/system-worker/src/ServiceChain/readServiceCommand.ts';
import { recordOriginalCommandOutcomeTx as recordServiceOutcome } from '../../../packages/system-worker/src/ServiceChain/recordOriginalCommandOutcomeTx.ts';
import { serviceChainDbConfig } from '../../../packages/system-worker/src/ServiceChain/serviceChainDbConfig.ts';
import { accountV1 } from '../../../packages/system-worker/tests/chain-command-delivery/accountV1.ts';
import { dispatcherV1 } from '../../../packages/system-worker/tests/chain-command-delivery/dispatcherV1.ts';
import config, {
  system,
} from '../../../packages/system-worker/tests/chain-command-delivery/system.ts';

vi.mock('cloudflare:workers', () => ({ env: {} }));

const systemSpec = makeSystemSpec({ system });
const noRemoteHistory = {
  getRepo: () => Effect.die('The first original uses local history'),
};
const noRemoteRepositories = Layer.mergeAll(
  Layer.succeed(AggregateChains, noRemoteHistory),
  Layer.succeed(AggregateVersionChains, noRemoteHistory),
  Layer.succeed(ServiceChains, noRemoteHistory),
  Layer.succeed(ServiceVersionChains, noRemoteHistory),
);

const parent = {
  commandName: 'dispatchWork',
  contractVersion: 1,
  origin: 'direct',
  payload: JSON.stringify({
    reservationId: 'rsv_refusal',
    expiresAt: -1,
    aggregateId: 'acc_destination',
  }),
} as const;

const refusal = {
  _tag: 'Failure',
  failure: {
    code: 'dispatch-work-refused',
    message: 'Source refused dispatch',
  },
};

const replayThrough = async (index: number) => {
  expect(index).toBe(0);
  return {
    result: { _tag: 'Success' as const, success: undefined },
    telemetry: emptyTelemetryBatch(),
  };
};

function observeDelivery() {
  const attempts: Effect.Effect<void, unknown>[] = [];
  const admitService = vi.fn(() => Effect.die('Unexpected Service admission'));
  const admitAggregate = vi.fn(() =>
    Effect.die('Unexpected Aggregate admission'),
  );
  return {
    attempts,
    admitService,
    admitAggregate,
    background: (attempt: Effect.Effect<void, unknown>) => {
      attempts.push(attempt);
    },
    // Let any leaked delivery reach its admission spy, even with a failed parent.
    verify: () => Effect.succeed(true),
    admit: ({ command }: ICommandDelivery) =>
      command.type === 'service' ? admitService() : admitAggregate(),
    acknowledge: () => Effect.void,
    commitWithRecovery: identity,
  };
}

describe('dispatchWork', () => {
  afterAll(() => config.managedRuntime.dispose());

  // 1. Execute dispatchWork. 2. Commit its refusal. 3. Drain the Service outbox.
  it.effect('ServiceChain source refusal dispatches neither operation', () =>
    Effect.gen(function* () {
      const key = {
        systemId: system.name,
        serviceName: 'dispatcher',
        serviceVersion: 1,
      };
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: serviceChainDbConfig,
      });
      const repo = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: makeResourceDbConfig({
          models: dispatcherV1.models,
          otherTables: serviceVersionRepoDbConfig.tables,
        }),
      });
      // 1 — Admit and execute the original in the addressed release.
      const admitted = yield* admitDirectServiceCommandTx(
        db,
        {
          key,
          command: {
            ...parent,
            serviceName: key.serviceName,
            serviceVersion: key.serviceVersion,
          },
        },
        systemSpec,
      );
      const releaseContext = yield* config.managedRuntime.contextEffect;
      const evaluated = yield* executeCommand({
        db: repo,
        key,
        command: { ...admitted, outcome: null },
        execution: yield* Semaphore.make(1),
        commitWithRecovery: identity,
        replayThrough,
      }).pipe(Effect.provideContext(releaseContext));
      // 2 — Commit the refusal to the original Chain.
      recordServiceOutcome(db, [1], [evaluated], key);

      // 3 — Drain any persisted operations and observe both admission boundaries.
      const { commandOperationOutbox } = serviceChainDbConfig.schema;
      const table = serviceChainDbConfig.tables.commandOperationOutbox;
      const delivery = observeDelivery();
      const queue = makeCommandDeliveryQueue({
        ...delivery,
        db,
        source: key,
        outboxTable: commandOperationOutbox,
        indexColumnName: 'serviceIndex',
        readPending: () =>
          db
            .select()
            .from(commandOperationOutbox)
            .all()
            .map(row => {
              const { serviceIndex: sourceIndex, ...operation } =
                Effect.runSync(
                  table
                    .decodeRow(row)
                    .pipe(Effect.flatMap(restoreSettlementRow)),
                );
              return { ...operation, sourceIndex };
            }),
        emittingRelease: () => key,
      });
      const rows = db.select().from(commandOperationOutbox).all();
      yield* queue.deliver;
      const drained = yield* Effect.all(delivery.attempts.map(Effect.exit));
      expect(delivery.admitService).not.toHaveBeenCalled();
      expect(delivery.admitAggregate).not.toHaveBeenCalled();
      expect(drained).toEqual([]);
      expect(rows).toEqual([]);
      expect(db.select().from(commandOperationOutbox).all()).toEqual([]);

      const retained = yield* readServiceCommand({ db, key, serviceIndex: 1 });
      expect(retained).toMatchObject({ id: admitted.id, outcome: refusal });
      assert(retained?.origin === 'direct');
      expect(retained.outcome).toEqual(evaluated.outcome);
    }).pipe(Effect.provide(noRemoteRepositories)),
  );

  // 1. Finalize dispatchWork. 2. Commit its refusal. 3. Drain the Aggregate outbox.
  it.effect('AggregateChain source refusal dispatches neither operation', () =>
    Effect.gen(function* () {
      const key = {
        systemId: system.name,
        aggregateName: 'account',
        aggregateVersion: 1,
        aggregateId: 'acc_source',
      };
      const db = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: aggregateChainDbConfig,
      });
      db.insert(aggregateChainDbConfig.schema.commandProgress)
        .values({
          singleton: 1,
          aggregateName: key.aggregateName,
          admittedThroughIndex: 0,
          finalizedThroughIndex: 0,
          compactedThroughIndex: 0,
        })
        .run();
      const repo = yield* makeProvisionedInMemorySqljsDb({
        dbConfig: makeResourceDbConfig({
          models: accountV1.models,
          otherTables: aggregateVersionRepoDbConfig.tables,
        }),
      });
      // 1 — Admit and execute the original in the addressed release.
      const admitted = yield* admitDirectAggregateCommandTx(db, {
        key,
        command: {
          ...parent,
          aggregateName: key.aggregateName,
          aggregateVersion: key.aggregateVersion,
          aggregateId: key.aggregateId,
        },
        systemSpec,
      });
      const releaseContext = yield* config.managedRuntime.contextEffect;
      const evaluated = yield* finalizeCommand({
        db: repo,
        key,
        command: { ...admitted, outcome: null },
        execution: yield* Semaphore.make(1),
        commitWithRecovery: identity,
        replayThrough,
      }).pipe(Effect.provideContext(releaseContext));
      // 2 — Commit the refusal to the original Chain.
      recordAggregateOutcome(db, [1], [evaluated], key);

      // 3 — Drain any persisted operations and observe both admission boundaries.
      const { commandOperationOutbox } = aggregateChainDbConfig.schema;
      const table = aggregateChainDbConfig.tables.commandOperationOutbox;
      const delivery = observeDelivery();
      const queue = makeCommandDeliveryQueue({
        ...delivery,
        db,
        source: key,
        outboxTable: commandOperationOutbox,
        indexColumnName: 'aggregateIndex',
        readPending: () =>
          db
            .select()
            .from(commandOperationOutbox)
            .all()
            .map(row => {
              const { aggregateIndex: sourceIndex, ...operation } =
                Effect.runSync(
                  table
                    .decodeRow(row)
                    .pipe(Effect.flatMap(restoreSettlementRow)),
                );
              return { ...operation, sourceIndex };
            }),
        emittingRelease: () => key,
      });
      const rows = db.select().from(commandOperationOutbox).all();
      yield* queue.deliver;
      const drained = yield* Effect.all(delivery.attempts.map(Effect.exit));
      expect(delivery.admitService).not.toHaveBeenCalled();
      expect(delivery.admitAggregate).not.toHaveBeenCalled();
      expect(drained).toEqual([]);
      expect(rows).toEqual([]);
      expect(db.select().from(commandOperationOutbox).all()).toEqual([]);

      const retained = yield* readAggregateCommand({
        db,
        key,
        aggregateIndex: 1,
      });
      expect(retained).toMatchObject({ id: admitted.id, outcome: refusal });
      assert(retained?.origin === 'direct');
      expect(retained.outcome).toEqual(evaluated.outcome);
    }).pipe(Effect.provide(noRemoteRepositories)),
  );
});
