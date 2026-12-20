import { readFileSync } from 'node:fs';

import { describe, expect, it } from '@effect/vitest';
import SQLiteESMFactory from '@livestore/wa-sqlite/dist/wa-sqlite.mjs';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import { StagingOutcomeSchema } from '@zerospin/core/contracts/StagingOutcomeSchema';
import { makeInMemorySQLite3 } from '@zerospin/core/drizzle/make/makeInMemorySQLite3/makeInMemorySQLite3';
import type {
  ISqliteClient,
  ISqliteDrizzleDb,
} from '@zerospin/core/drizzle/types';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { modelRef } from '@zerospin/core/models/modelRef';
import type { INodeOptimisticView } from '@zerospin/core/Node/makeNodeOptimisticView';
import type {
  IAggregateNodeDelivery,
  IServiceNodeDelivery,
} from '@zerospin/core/Node/types';
import type { IInstalledNodeView } from '@zerospin/core/Node/validateNodeDelivery';
import { defineService } from '@zerospin/core/service/defineService';
import { makeServiceRelease } from '@zerospin/core/service/make/makeServiceRelease';
import { makeServiceNodeOptimisticView } from '@zerospin/core/ServiceNode/makeServiceNodeOptimisticView';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { serviceSessionRepoDbConfig } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { primitives } from '@zerospin/shapes';
import { eq, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { nodeDb, openReplica } from './nodeDb.ts';

const assignedA: `cmd_${string}` =
  'cmd_account_019e0010-1234-7800-8000-000000000001';
const counter = defineModel({ name: 'counter', abbreviation: 'cnt' });
const counterV1 = makeModelVersion(counter, {
  version: 1,
  attributes: { amount: primitives.integer() },
  indexes: [],
});
const models = { counter: counterV1 };
const wasmBinary = readFileSync(
  new URL(import.meta.resolve('@livestore/wa-sqlite/dist/wa-sqlite.wasm')),
);
const openMemory = () =>
  makeInMemorySQLite3(() => SQLiteESMFactory({ wasmBinary }));
const baselineResource = {
  modelName: 'counter',
  version: 1,
  id: 'cnt_shared',
  amount: 0,
  createdAt: new Date('2026-10-26T00:00:00.000Z'),
  updatedAt: new Date('2026-10-26T00:00:00.000Z'),
};
const seeded = [
  baselineResource,
  ...Array.from({ length: 64 }, (_, i) => ({
    ...baselineResource,
    id: 'cnt_other' + i,
  })),
];
const privateFailure = {
  _tag: 'ZerospinError' as const,
  code: 'publication-rejected',
  scope: 'contract' as const,
  message: 'Private A failure',
  status: null,
  extra: { command: 'A' },
};

function observeResources(client: ISqliteClient, statements: string[]) {
  const prepare = client.sqlite3.statements;
  client.sqlite3.statements = (db, query, options) => {
    if (
      /\b(?:from|into|update) ["`]?(?:counter|selection)\b|foreign_key_check/i.test(
        query,
      )
    ) {
      statements.push(query);
    }
    return prepare(db, query, options);
  };
  return client;
}

function readSharedCounter(db: ISqliteDrizzleDb) {
  return db
    .select()
    .from(counterV1.drizzleSchema)
    .where(eq(counterV1.drizzleSchema.id, 'cnt_shared'))
    .get();
}

/** Keep the attachment's installation state through its first live delta. */
async function observeInstallation<
  DELIVERY extends IAggregateNodeDelivery | IServiceNodeDelivery,
>(
  subscribe: (
    view: (delivery: DELIVERY) => Promise<void>,
  ) => Promise<{ detach(): void }>,
  install: (input: {
    delivery: DELIVERY;
    installed: IInstalledNodeView<DELIVERY> | undefined;
  }) => IInstalledNodeView<DELIVERY> | 'gap',
) {
  let installed: IInstalledNodeView<DELIVERY> | undefined;
  const next = Promise.withResolvers<DELIVERY>();
  const subscription = await subscribe(async delivery => {
    try {
      const result = install({ delivery, installed });
      if (result === 'gap') {
        throw new Error('Unexpected gap after subscription snapshot');
      }
      installed = result;
      if (delivery._tag === 'Delta') next.resolve(delivery);
    } catch (error) {
      if (delivery._tag === 'Delta') next.reject(error);
      throw error;
    }
  });
  return { delta: next.promise.finally(() => subscription.detach()) };
}

describe('SQLite Node publication', () => {
  /*
   * 1. Accept during snapshot delivery, then retry without a new allocation.
   * 2. Reconcile a private final and a shared change in one transaction.
   * 3. Join a selected final on a later admission and check a fresh projection.
   */
  it.effect(
    'Aggregate publishes one prediction per allocation and joins a late admission to its final',
    () =>
      Effect.gen(function* () {
        let evaluations = 0;
        const increment = makeAggregateContractRelease(
          defineAggregateContract('increment'),
          {
            version: 1,
            payload: { step: primitives.integer() },
            result: Schema.Number,
            models: {
              counter: {
                model: models.counter,
                fields: ['amount'],
              },
            },
            operations: { update: counterV1.operations.update },
            program: Effect.fn('AggregateIncrement.program')(function* (props) {
              const { db, operations, payload } = props;
              evaluations++;
              const row = yield* db.findFirst(counterV1, {
                where: { id: { eq: 'cnt_shared' } },
              });
              if (row === undefined) {
                throw new Error('Missing seeded counter');
              }
              yield* operations.update({
                resourceId: row.id,
                attributes: { amount: row.amount + payload.step },
              });
              return row.amount + payload.step;
            }),
          },
        );
        const release = makeAggregateRelease(
          defineAggregate({ name: 'publication' }),
          { version: 1, models, system: { increment }, actors: {} },
        );
        const definition = makeAggregateSessionDefinition<ISystem>()({
          systemName: 'publication',
          aggregateName: release.name,
          aggregateVersion: release.version,
          actorName: 'member',
          actorVersion: 1,
          sessionName: 'counter',
          claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
          models: release.models,
          contracts: release.contracts,
        });
        const storage = yield* openTestDb({});
        const statements: string[] = [];
        observeResources(storage.db.$client, statements);
        const context = yield* Effect.context<never>();
        const view = yield* Effect.promise(() =>
          makeAggregateNodeOptimisticView({
            sessionDefinition: definition,
            openMemory: async () =>
              observeResources(await openMemory(), statements),
            runSync: Effect.runSyncWith(context),
          }),
        );
        const node = new AggregateNode(
          nodeDb(storage.db.$client),
          {
            identity: {
              apiUrl: 'https://publication.example',
              publishableKey: 'pub_publication',
              systemName: definition.systemName,
              aggregateName: definition.aggregateName,
              aggregateVersion: definition.aggregateVersion,
              aggregateId: 'publication',
              actorName: definition.actorName,
              actorVersion: definition.actorVersion,
              sessionName: definition.sessionName,
              claims: { aggregateId: 'publication' },
              definitionHash: 'publication',
            },
            lock: makeAggregateSessionLock(definition),
          },
          view,
          definition,
        );
        yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
        yield* Effect.promise(() => node.initialize());
        yield* Effect.promise(() =>
          node.initializeBaseline({
            aggregateIndex: 0,
            dispositionChainHash: '0'.repeat(64),
            resolvedThrough: 0,
            resources: seeded,
          }),
        );
        const commandA = {
          id: null,
          nodeId: null,
          nodeIndex: null,
          pushIndex: null,
          sessionId: 'sesn_publication' as const,
          sessionIndex: 1,
          commandName: 'increment',
          contractVersion: 1,
          payload: '{"step":1}',
          kind: 'actor' as const,
          aggregateName: definition.aggregateName,
          aggregateVersion: definition.aggregateVersion,
          aggregateId: 'publication',
          actorName: definition.actorName,
          actorVersion: definition.actorVersion,
          sessionName: definition.sessionName,
          claims: { aggregateId: 'publication' },
          stagingOutcome: {
            result: 1,
            completedAt: '2026-10-26T01:00:00.000Z',
          },
        } satisfies IAggregateNodeCommand;
        const commandB = {
          ...commandA,
          sessionIndex: 2,
          stagingOutcome: {
            result: 2,
            completedAt: '2026-10-26T01:00:01.000Z',
          },
        };

        const origin = yield* openReplica(
          models,
          aggregateSessionRepoDbConfig.tables,
        );
        const bystander = yield* openReplica(
          models,
          aggregateSessionRepoDbConfig.tables,
        );
        const { commands } = aggregateSessionRepoDbConfig.schema;
        origin
          .insert(commands)
          .values(
            yield* aggregateSessionRepoDbConfig.tables.commands.encodeRow({
              sessionIndex: commandB.sessionIndex,
              commandName: commandB.commandName,
              payload: commandB.payload,
              stagingOutcome: yield* Schema.decodeUnknownEffect(
                StagingOutcomeSchema,
              )(commandB.stagingOutcome),
              nodeId: null,
              nodeIndex: null,
              pushIndex: null,
              inverseOperations: null,
              aggregateIndex: null,
              failure: null,
            }),
          )
          .run();

        yield* Effect.promise(async () => {
          // 1 — Reject a malformed payload before the first snapshot can run replay.
          await expect(
            node.accept({ ...commandA, payload: '{' }),
          ).rejects.toMatchObject({ code: 'node-command-invalid' });
          await expect(
            node.accept({ ...commandA, payload: '{}' }),
          ).rejects.toMatchObject({ code: 'node-command-invalid' });
          const allocation = Promise.withResolvers<IAggregateNodeDelivery>();
          const retry = Promise.withResolvers<IAggregateNodeDelivery>();
          const resolved = Promise.withResolvers<IAggregateNodeDelivery>();
          await node.subscribe({
            sessionId: commandA.sessionId,
            requests: () => [commandA, commandB],
            async view(delivery) {
              if (delivery._tag === 'Snapshot' && delivery.nodeIndex === 0) {
                expect(delivery.commandCoverage).toMatchObject([
                  { nodeId: null },
                  { nodeId: null },
                ]);
                expect((await node.snapshot()).nodeIndex).toBe(0);
                await node.accept(commandA);
              } else if (delivery._tag === 'Delta') {
                if (delivery.afterNodeIndex === 0) allocation.resolve(delivery);
                if (delivery.afterNodeIndex === 1 && delivery.nodeIndex === 1) {
                  retry.resolve(delivery);
                }
                if (delivery.nodeIndex === 4) resolved.resolve(delivery);
              }
            },
          });
          expect(await allocation.promise).toMatchObject({
            _tag: 'Delta',
            afterNodeIndex: 0,
            nodeIndex: 1,
            delta: { upserted: [{ id: 'cnt_shared', amount: 1 }], deleted: [] },
            commandCoverage: [{ nodeIndex: 1, pushIndex: 1, resolution: null }],
          });
          await node.accept(commandA);
          expect(await retry.promise).toMatchObject({
            _tag: 'Delta',
            afterNodeIndex: 1,
            nodeIndex: 1,
            delta: { upserted: [], deleted: [] },
            commandCoverage: [{ nodeIndex: 1, pushIndex: 1, resolution: null }],
          });
          expect(evaluations).toBe(1);
          await expect(
            node.accept({ ...commandA, payload: '{"changed":true}' }),
          ).rejects.toMatchObject({ code: 'node-command-input-conflict' });
          await expect(
            node.accept({ ...commandB, sessionIndex: 0 }),
          ).rejects.toMatchObject({ code: 'node-command-invalid' });
          await expect(
            node.accept(commandB, 'node_replaced'),
          ).rejects.toMatchObject({ code: 'outbox-source-replaced' });
          await expect(
            node.accept({ ...commandB, claims: { aggregateId: 'another' } }),
          ).rejects.toMatchObject({ code: 'node-command-identity-mismatch' });
          // 2 — The other subscriber sees the same row change without the resolution.
          const other = Promise.withResolvers<IAggregateNodeDelivery>();
          await node.subscribe({
            sessionId: 'sesn_other',
            requests: () => [],
            async view(delivery) {
              if (delivery.nodeIndex === 4) other.resolve(delivery);
            },
          });
          statements.length = 0;
          const retainedB = await node.accept(commandB);
          expect(evaluations).toBe(2);
          await node.receiveCommand(
            {
              pushIndex: 1,
              id: assignedA,
              commandName: 'increment',
              aggregateIndex: 1,
              dispositionChainHash: '1'.repeat(64),
              failure: privateFailure,
              delta: { upserted: [], deleted: [] },
            },
            {
              id: 'cmd_foreign',
              commandName: 'foreignChange',
              aggregateIndex: 2,
              dispositionChainHash: '2'.repeat(64),
              failure: null,
              delta: {
                upserted: [{ ...baselineResource, amount: 20 }],
                deleted: [],
              },
            },
          );
          expect(evaluations).toBe(3);
          expect(await resolved.promise).toMatchObject({
            _tag: 'Delta',
            nodeIndex: 4,
            pushIndex: 2,
            outcomeIndex: 1,
            metadata: {
              aggregateIndex: 2,
              admittedThroughPushIndex: 1,
              dispositionChainHash: '2'.repeat(64),
            },
            delta: { upserted: [{ amount: 21 }], deleted: [] },
            commandCoverage: [
              {
                nodeIndex: 1,
                pushIndex: 1,
                resolution: { id: assignedA, failure: privateFailure },
              },
            ],
          });
          expect(await other.promise).toMatchObject({
            _tag: 'Delta',
            commandCoverage: [],
            delta: { upserted: [{ amount: 21 }], deleted: [] },
          });
          await node.admitted({
            pushIndex: 1,
            admission: { _tag: 'Admitted', id: assignedA },
          });
          expect(await node.accept(commandB)).toEqual(retainedB);
          expect(evaluations).toBe(3);
          await expect(
            node.admitted({
              pushIndex: 2,
              admission: { _tag: 'Admitted', id: assignedA },
            }),
          ).rejects.toMatchObject({ code: 'node-admission-conflict' });
          const finalB = {
            id: 'cmd_other',
            commandName: 'increment',
            aggregateIndex: 3,
            dispositionChainHash: '3'.repeat(64),
            failure: null,
            delta: { upserted: [], deleted: [] },
          } as const;
          // 3 — The admission ID can match a selected final at the same Node position.
          await node.receiveCommand(finalB);
          expect(statements.some(query => /insert/i.test(query))).toBe(true);
          expect(
            statements.filter(query => !/where|insert/i.test(query)),
          ).toEqual([]);
          const replicas = [
            {
              db: origin,
              sessionId: commandB.sessionId,
              requests: () => [commandB],
            },
            { db: bystander, sessionId: 'sesn_bystander', requests: () => [] },
          ] as const;
          const installs = [];
          for (const { db, sessionId, requests } of replicas) {
            const { delta } = await observeInstallation<IAggregateNodeDelivery>(
              view => node.subscribe({ sessionId, requests, view }),
              input =>
                Effect.runSync(
                  installAggregateNodeView({
                    db,
                    definition,
                    sessionId,
                    ...input,
                  }),
                ),
            );
            installs.push({ db, delta });
            expect(readSharedCounter(db)).toMatchObject({ amount: 21 });
          }
          statements.length = 0;
          await node.admitted({
            pushIndex: 2,
            admission: { _tag: 'Admitted', id: finalB.id },
          });
          await Promise.all(
            installs.map(async ({ db, delta }) => {
              const change = await delta;
              expect(change).toMatchObject({
                _tag: 'Delta',
                afterNodeIndex: 5,
                nodeIndex: 5,
                pushIndex: 2,
                outcomeIndex: 2,
                metadata: {
                  aggregateIndex: 3,
                  dispositionChainHash: '3'.repeat(64),
                  admittedThroughPushIndex: 2,
                },
                delta: { upserted: [{ amount: 20 }], deleted: [] },
                commandCoverage:
                  db === origin
                    ? [{ pushIndex: 2, resolution: { id: finalB.id } }]
                    : [],
              });
              expect(readSharedCounter(db)).toMatchObject({ amount: 20 });
            }),
          );
          expect(
            statements.filter(query => !/where|insert/i.test(query)),
          ).toEqual([]);
          expect(origin.select().from(commands).get()).toMatchObject({
            sessionIndex: commandB.sessionIndex,
            pushIndex: 2,
            aggregateIndex: 3,
            inverseOperations: null,
          });
          expect(bystander.select().from(commands).all()).toEqual([]);
          const commandC = { ...commandB, sessionIndex: 3 };
          await node.accept(commandC);
          const current = await node.snapshot({
            pendingCommands: [commandB, commandC],
          });
          await node.close();
          const reopened = new AggregateNode(
            node.db,
            node.definition,
            await makeAggregateNodeOptimisticView({
              sessionDefinition: definition,
              openMemory,
              runSync: Effect.runSyncWith(context),
            }),
            definition,
          );
          try {
            await reopened.initialize(false);
            const fresh = await reopened.snapshot({
              pendingCommands: [commandB, commandC],
            });
            expect(new Set(fresh.resources)).toEqual(
              new Set(current.resources),
            );
            expect({ ...fresh, resources: [] }).toEqual({
              ...current,
              resources: [],
            });
          } finally {
            await reopened.close();
          }
        });
      }),
  );
  /*
   * 1. Stage two predictions and recover the second allocation on retry.
   * 2. Resolve a private final and then a historical final.
   * 3. Interrupt replay and compare the recovered projection with durable state.
   * 4. Match an already selected final while an earlier push remains unresolved.
   */
  it.effect(
    'Service replays once per batch, ignores historical writes and recovers a failed projection',
    () =>
      Effect.gen(function* () {
        let evaluations = 0;
        let failReplay = false;
        const increment = makeServiceContractRelease(
          defineServiceContract('increment'),
          {
            version: 1,
            payload: {},
            result: Schema.Number,
            models: {
              counter: {
                model: models.counter,
                fields: ['amount'],
              },
            },
            operations: { update: counterV1.operations.update },
            program: Effect.fn('ServiceIncrement.program')(function* (props) {
              const { db, operations } = props;
              evaluations++;
              if (failReplay) {
                failReplay = false;
                throw new Error('Projection interrupted');
              }
              const row = yield* db.findFirst(counterV1, {
                where: { id: { eq: 'cnt_shared' } },
              });
              if (row === undefined) {
                throw new Error('Missing seeded counter');
              }
              yield* operations.update({
                resourceId: row.id,
                attributes: { amount: row.amount + 1 },
              });
              return row.amount + 1;
            }),
          },
        );
        const release = makeServiceRelease(
          defineService({ name: 'publication' }),
          { version: 1, models, system: { increment } },
        );
        const definition = makeServiceSessionDefinition({
          systemName: 'publication',
          serviceName: release.name,
          serviceVersion: release.version,
          actorName: 'member',
          actorVersion: 1,
          sessionName: 'counter',
          claimsSchema: Schema.Struct({}),
          models: release.models,
          contracts: release.contracts,
        });
        const storage = yield* openTestDb({});
        const statements: string[] = [];
        observeResources(storage.db.$client, statements);
        const context = yield* Effect.context<never>();
        const view = yield* Effect.promise(() =>
          makeServiceNodeOptimisticView({
            sessionDefinition: definition,
            openMemory: async () =>
              observeResources(await openMemory(), statements),
            runSync: Effect.runSyncWith(context),
          }),
        );
        const node = new ServiceNode(
          nodeDb(storage.db.$client),
          {
            identity: {
              apiUrl: 'https://publication.example',
              publishableKey: 'pub_publication',
              systemName: definition.systemName,
              serviceName: definition.serviceName,
              serviceVersion: definition.serviceVersion,
              actorName: definition.actorName,
              actorVersion: definition.actorVersion,
              sessionName: definition.sessionName,
              claims: {},
              definitionHash: 'publication',
            },
            lock: makeServiceSessionLock(definition),
          },
          view,
          definition,
        );
        yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
        yield* Effect.promise(() => node.initialize());
        yield* Effect.promise(() =>
          node.initializeBaseline({
            serviceIndex: 3,
            dispositionChainHash: '0'.repeat(64),
            resolvedThrough: 0,
            resources: seeded,
          }),
        );
        const commandA = {
          id: null,
          nodeId: null,
          nodeIndex: null,
          pushIndex: null,
          sessionId: 'sesn_publication' as const,
          sessionIndex: 1,
          commandName: 'increment',
          contractVersion: 1,
          payload: '{}',
          kind: 'actor' as const,
          serviceName: definition.serviceName,
          actorName: definition.actorName,
          actorVersion: definition.actorVersion,
          sessionName: definition.sessionName,
          claims: {},
          stagingOutcome: {
            result: 1,
            completedAt: '2026-10-26T01:00:00.000Z',
          },
        } satisfies IServiceNodeCommand;
        const commandB = {
          ...commandA,
          sessionIndex: 2,
          stagingOutcome: {
            result: 2,
            completedAt: '2026-10-26T01:00:01.000Z',
          },
        };

        const commandD = {
          ...commandB,
          sessionId: 'sesn_fourth' as const,
          sessionIndex: 1,
          stagingOutcome: {
            result: 42,
            completedAt: '2026-10-26T01:00:04.000Z',
          },
        };
        const origin = yield* openReplica(
          models,
          serviceSessionRepoDbConfig.tables,
        );
        const bystander = yield* openReplica(
          models,
          serviceSessionRepoDbConfig.tables,
        );
        const { commands } = serviceSessionRepoDbConfig.schema;
        origin
          .insert(commands)
          .values(
            yield* serviceSessionRepoDbConfig.tables.commands.encodeRow({
              sessionIndex: commandD.sessionIndex,
              commandName: commandD.commandName,
              payload: commandD.payload,
              stagingOutcome: yield* Schema.decodeUnknownEffect(
                StagingOutcomeSchema,
              )(commandD.stagingOutcome),
              nodeId: null,
              nodeIndex: null,
              pushIndex: null,
              inverseOperations: null,
              serviceIndex: null,
              failure: null,
            }),
          )
          .run();

        yield* Effect.promise(async () => {
          // 1 — Both subscribers share the same prediction and replay work.
          await expect(
            node.accept({ ...commandA, payload: '{"extra":1}' }),
          ).rejects.toMatchObject({ code: 'node-command-invalid' });
          const resolved = Promise.withResolvers<IServiceNodeDelivery>();
          const late = Promise.withResolvers<IServiceNodeDelivery>();
          const retry = Promise.withResolvers<IServiceNodeDelivery>();
          const recovered = Promise.withResolvers<IServiceNodeDelivery>();
          const other = Promise.withResolvers<IServiceNodeDelivery>();
          const tracked: IServiceNodeCommand[] = [];
          const unrelated: IServiceNodeCommand[] = [];
          await node.subscribe({
            sessionId: 'sesn_other',
            trackOwnCommand: command => unrelated.push(command),
            requests: () => [],
            async view(delivery) {
              if (delivery.nodeIndex === 4) other.resolve(delivery);
            },
          });
          await node.subscribe({
            sessionId: commandA.sessionId,
            trackOwnCommand: command => tracked.push(command),
            requests: () => [commandA, commandB],
            async view(delivery) {
              if (delivery._tag === 'Snapshot' && delivery.nodeIndex === 0) {
                expect((await node.snapshot()).nodeIndex).toBe(0);
                await node.accept(commandA);
              }
              if (delivery.nodeIndex === 4) resolved.resolve(delivery);
              if (
                delivery._tag === 'Delta' &&
                delivery.afterNodeIndex === 2 &&
                delivery.nodeIndex === 2
              ) {
                retry.resolve(delivery);
              }
              if (delivery.nodeIndex === 5) late.resolve(delivery);
              if (delivery.nodeIndex === 7) recovered.resolve(delivery);
            },
          });
          statements.length = 0;
          const retainedB = await node.accept(commandB);
          expect(await node.accept(commandB)).toEqual(retainedB);
          expect(tracked).toEqual([commandA, commandB]);
          expect(unrelated).toEqual([]);
          expect(await retry.promise).toMatchObject({
            delta: { upserted: [], deleted: [] },
            commandCoverage: [{ ...retainedB, resolution: null }],
          });
          expect(evaluations).toBe(2);
          // 2 — Neither the empty final nor the historical final may restore an old row.
          await node.receiveCommand(
            {
              pushIndex: 1,
              id: assignedA,
              commandName: 'increment',
              serviceIndex: 1,
              dispositionChainHash: '1'.repeat(64),
              failure: privateFailure,
              delta: { upserted: [], deleted: [] },
            },
            {
              id: 'cmd_foreign',
              commandName: 'foreignChange',
              serviceIndex: 4,
              dispositionChainHash: '2'.repeat(64),
              failure: null,
              delta: {
                upserted: [{ ...baselineResource, amount: 20 }],
                deleted: [],
              },
            },
          );
          expect(evaluations).toBe(3);
          expect(await resolved.promise).toMatchObject({
            _tag: 'Delta',
            nodeIndex: 4,
            pushIndex: 2,
            outcomeIndex: 1,
            metadata: {
              serviceIndex: 4,
              admittedThroughPushIndex: 1,
              dispositionChainHash: '2'.repeat(64),
            },
            delta: { upserted: [{ amount: 21 }], deleted: [] },
            commandCoverage: [
              {
                nodeIndex: 1,
                pushIndex: 1,
                resolution: { id: assignedA, failure: privateFailure },
              },
            ],
          });
          expect(await other.promise).toMatchObject({
            _tag: 'Delta',
            commandCoverage: [],
            delta: { upserted: [{ amount: 21 }], deleted: [] },
          });
          await node.admitted({
            pushIndex: 2,
            admission: { _tag: 'Admitted', id: 'cmd_late' },
          });
          await node.receiveCommand({
            id: 'cmd_late',
            commandName: 'increment',
            serviceIndex: 2,
            dispositionChainHash: '1'.repeat(64),
            failure: null,
            delta: {
              upserted: [{ ...baselineResource, amount: 999 }],
              deleted: [],
            },
          });
          expect(await late.promise).toMatchObject({
            _tag: 'Delta',
            nodeIndex: 5,
            outcomeIndex: 2,
            metadata: {
              serviceIndex: 4,
              admittedThroughPushIndex: 2,
              dispositionChainHash: '2'.repeat(64),
            },
            delta: { upserted: [{ amount: 20 }], deleted: [] },
            commandCoverage: [
              {
                nodeIndex: 2,
                pushIndex: 2,
                resolution: { serviceIndex: 2, id: 'cmd_late' },
              },
            ],
          });
          expect(statements.some(query => /insert/i.test(query))).toBe(true);
          expect(
            statements.filter(query => !/where|insert/i.test(query)),
          ).toEqual([]);
          const commandC = { ...commandB, sessionIndex: 3 };
          // 3 — A projection fault must leave the durable history available to replay.
          const allocationC = await node.accept(commandC);
          let storageRepairs = 0;
          node.setConnectedRecoveryHandler(() => {
            storageRepairs++;
            return true;
          });
          failReplay = true;
          await node.receiveCommand({
            id: 'cmd_interrupted',
            commandName: 'foreignChange',
            serviceIndex: 5,
            dispositionChainHash: '5'.repeat(64),
            failure: null,
            delta: {
              upserted: [{ ...baselineResource, amount: 40 }],
              deleted: [],
            },
          });
          expect(storageRepairs).toBe(0);
          const durable = await node.snapshot({
            authoritative: true,
            pendingCommands: [commandB, commandC],
          });
          expect(durable).toMatchObject({
            nodeIndex: 7,
            pushIndex: 3,
            outcomeIndex: 2,
            metadata: { serviceIndex: 5, dispositionChainHash: '5'.repeat(64) },
            commandCoverage: [
              { resolution: { id: 'cmd_late' } },
              { ...allocationC, resolution: null },
            ],
          });
          expect(
            durable.resources.find(row => row.id === 'cnt_shared')?.amount,
          ).toBe(40);
          const replacement = await recovered.promise;
          expect(replacement._tag).toBe('Snapshot');
          if (replacement._tag !== 'Snapshot') {
            throw new Error('Expected projection recovery');
          }
          expect(new Set(replacement.resources)).toEqual(
            new Set(
              durable.resources.map(row =>
                row.id === 'cnt_shared'
                  ? {
                      ...row,
                      amount: 41,
                      updatedAt: new Date(commandC.stagingOutcome.completedAt),
                    }
                  : row,
              ),
            ),
          );
          expect(node.status().blockedWork).toBe(false);
          expect(evaluations).toBe(6);

          // 4 — C still blocks outcomeIndex. The second delivery of D only binds its push.
          await node.accept(commandD);
          await node.admitted({
            pushIndex: 3,
            admission: { _tag: 'AlreadyAdmitted' },
          });
          await node.admitted({
            pushIndex: 4,
            admission: { _tag: 'AlreadyAdmitted' },
          });
          const finalD = {
            id: 'cmd_fourth',
            commandName: 'increment',
            serviceIndex: 6,
            dispositionChainHash: '6'.repeat(64),
            failure: null,
            delta: { upserted: [], deleted: [] },
          } as const;
          await node.receiveCommand(finalD);
          const replicas = [
            {
              db: origin,
              sessionId: commandD.sessionId,
              requests: () => [commandD],
            },
            { db: bystander, sessionId: 'sesn_bystander', requests: () => [] },
          ] as const;
          const installs = [];
          for (const { db, sessionId, requests } of replicas) {
            const { delta } = await observeInstallation<IServiceNodeDelivery>(
              view => node.subscribe({ sessionId, requests, view }),
              input =>
                Effect.runSync(
                  installServiceNodeView({
                    db,
                    definition,
                    sessionId,
                    ...input,
                  }),
                ),
            );
            installs.push({ db, delta });
            expect(readSharedCounter(db)).toMatchObject({ amount: 42 });
          }
          statements.length = 0;
          await node.receiveCommand({ ...finalD, pushIndex: 4 });
          await Promise.all(
            installs.map(async ({ db, delta }) => {
              const change = await delta;
              expect(change).toMatchObject({
                _tag: 'Delta',
                afterNodeIndex: 9,
                nodeIndex: 9,
                pushIndex: 4,
                outcomeIndex: 2,
                metadata: {
                  serviceIndex: 6,
                  dispositionChainHash: '6'.repeat(64),
                  admittedThroughPushIndex: 4,
                },
                delta: { upserted: [{ amount: 41 }], deleted: [] },
                commandCoverage:
                  db === origin
                    ? [{ pushIndex: 4, resolution: { id: finalD.id } }]
                    : [],
              });
              expect(readSharedCounter(db)).toMatchObject({ amount: 41 });
            }),
          );
          expect(
            statements.filter(query => !/where|insert/i.test(query)),
          ).toEqual([]);
          expect(origin.select().from(commands).get()).toMatchObject({
            sessionIndex: commandD.sessionIndex,
            pushIndex: 4,
            serviceIndex: 6,
            inverseOperations: null,
          });
          expect(bystander.select().from(commands).all()).toEqual([]);
        });
      }),
  );
});

describe('Node replay with deferred references', () => {
  const selectionV1 = makeModelVersion(
    defineModel({ name: 'selection', abbreviation: 'sel' }),
    {
      version: 1,
      attributes: {
        counterId: modelRef({
          model: counter,
          nullable: false,
          relation: 'counter',
          inverse: 'selections',
        }),
      },
      indexes: [],
    },
  );
  const selection = {
    modelName: 'selection',
    version: 1,
    id: 'sel_current',
    counterId: 'cnt_shared',
    createdAt: baselineResource.createdAt,
    updatedAt: baselineResource.updatedAt,
  };
  const destination = { ...baselineResource, id: 'cnt_destination' };
  const move = {
    resourceId: 'sel_current',
    property: 'counterId',
    prevId: 'cnt_shared',
    nextId: 'cnt_destination',
  } as const;
  const bindings = {
    systemName: 'publication',
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'counter',
    models: { counter: counterV1, selection: selectionV1 },
  } as const;
  const original = {
    id: null,
    nodeId: 'node_one',
    nodeIndex: 1,
    pushIndex: 1,
    sessionId: 'sesn_one',
    sessionIndex: 1,
    kind: 'actor',
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'counter',
    commandName: 'selectCounter',
    contractVersion: 1,
    payload: '{}',
    stagingOutcome: { result: null, completedAt: '2026-10-26T01:00:00.000Z' },
  } as const;
  const selected = {
    ...selection,
    counterId: destination.id,
    updatedAt: new Date(original.stagingOutcome.completedAt),
  };

  /*
   * 1. Predict a move to an existing counter.
   * 2. Remove that counter while the move is outstanding.
   * 3. Restore it without submitting another original or rebuilding the projection.
   */
  function expectMoveReactivation<COMMAND>(
    view: INodeOptimisticView<COMMAND>,
    command: NoInfer<COMMAND>,
    statements: string[],
  ) {
    // 1 — Observe only the incremental work after the initial projection.
    view.rebuild([...seeded, destination, selection], []);
    statements.length = 0;
    expect(view.append(command)).toEqual({ upserted: [selected], deleted: [] });

    // 2 — Only the move should roll back. The parent's deletion must still commit.
    const deleted = [{ modelName: 'counter', id: destination.id }];
    expect(view.reconcile([{ upserted: [], deleted }], new Set())).toEqual({
      upserted: [selection],
      deleted,
    });

    // 3 — The original moves the selection again at its original staging time.
    const resumed = view.reconcile(
      [{ upserted: [destination], deleted: [] }],
      new Set(),
    );
    expect(resumed.deleted).toEqual([]);
    expect(new Set(resumed.upserted)).toEqual(new Set([destination, selected]));
    expect(
      statements.some(query => /select.*counter.*where/i.test(query)),
    ).toBe(true);
    expect(statements.filter(query => !/where|insert/i.test(query))).toEqual(
      [],
    );
  }

  it.effect(
    'Aggregate reactivates a move after its missing parent returns',
    () =>
      Effect.gen(function* () {
        const selectCounter = makeAggregateContractRelease(
          defineAggregateContract('selectCounter'),
          {
            version: 1,
            payload: {},
            operations: { move: selectionV1.operations.move },
            program: Effect.fn('selectCounter')(function* (props) {
              const { operations } = props;
              yield* operations.move(move);
            }),
          },
        );
        const definition = makeAggregateSessionDefinition<ISystem>()({
          ...bindings,
          aggregateName: 'publication',
          aggregateVersion: 1,
          claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
          contracts: { selectCounter },
        });
        const statements: string[] = [];
        const context = yield* Effect.context<never>();
        const client = yield* Effect.promise(openMemory);
        const view = yield* Effect.promise(() =>
          makeAggregateNodeOptimisticView({
            sessionDefinition: definition,
            openMemory: async () => observeResources(client, statements),
            runSync: Effect.runSyncWith(context),
          }),
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => view.close()));
        expectMoveReactivation(
          view,
          {
            ...original,
            aggregateName: 'publication',
            aggregateVersion: 1,
            aggregateId: 'one',
            claims: { aggregateId: 'one' },
          },
          statements,
        );
        // Checking references to a deleted parent must avoid scanning its children
        // even when the application declares no index on the reference.
        const plan = yield* Effect.promise(() =>
          nodeDb(client).values<[number, number, number, string]>(
            sql`EXPLAIN QUERY PLAN SELECT id FROM selection WHERE counterId = ${destination.id} LIMIT 1`,
          ),
        );
        expect(plan.map(row => row[3])).toEqual([
          expect.stringMatching(/SEARCH selection USING .*INDEX/iu),
        ]);
      }),
  );
  it.effect('Service reactivates a move after its missing parent returns', () =>
    Effect.gen(function* () {
      const selectCounter = makeServiceContractRelease(
        defineServiceContract('selectCounter'),
        {
          version: 1,
          payload: {},
          operations: { move: selectionV1.operations.move },
          program: Effect.fn('selectCounter')(function* (props) {
            const { operations } = props;
            yield* operations.move(move);
          }),
        },
      );
      const definition = makeServiceSessionDefinition({
        ...bindings,
        serviceName: 'publication',
        serviceVersion: 1,
        claimsSchema: Schema.Struct({}),
        contracts: { selectCounter },
      });
      const statements: string[] = [];
      const context = yield* Effect.context<never>();
      const view = yield* Effect.promise(() =>
        makeServiceNodeOptimisticView({
          sessionDefinition: definition,
          openMemory: async () =>
            observeResources(await openMemory(), statements),
          runSync: Effect.runSyncWith(context),
        }),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => view.close()));
      expectMoveReactivation(
        view,
        { ...original, serviceName: 'publication', claims: {} },
        statements,
      );
    }),
  );
});

describe('Node unique label transfers', () => {
  const folder = defineModel({ name: 'folder', abbreviation: 'fld' });
  const folderV1 = makeModelVersion(folder, {
    version: 1,
    attributes: { label: primitives.text() },
    indexes: [{ name: 'unique_label', columns: ['label'], unique: true }],
  });
  const binding = {
    systemName: 'labels',
    actorName: 'member',
    actorVersion: 1,
    sessionName: 'folders',
  } as const;
  const identity = {
    ...binding,
    apiUrl: 'https://labels.example',
    publishableKey: 'pub_labels',
    definitionHash: 'labels',
  };
  const a = {
    modelName: 'folder',
    version: 1,
    id: 'fld_a',
    label: 'A',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
  const b = { ...a, id: 'fld_b', label: 'B' };
  const stable = { ...a, id: 'fld_unchanged', label: 'Unchanged' };
  const baseline = {
    resolvedThrough: 0,
    dispositionChainHash: '0'.repeat(64),
    resources: [a, b, stable],
  };
  const transfer = {
    id: 'cmd_transfer',
    commandName: 'transfer',
    dispositionChainHash: '1'.repeat(64),
    failure: null,
    delta: {
      upserted: [
        { ...a, label: 'B' },
        { ...b, label: 'C' },
        { ...stable, updatedAt: new Date(1) },
      ],
      deleted: [],
    },
  } as const;

  async function prepareTransfer(node: AggregateNode | ServiceNode) {
    await node.initializeConnectedStorage();
    await node.db
      .run(sql`CREATE TEMP TRIGGER preserve_folder BEFORE DELETE ON folder
      WHEN OLD.id = 'fld_unchanged' BEGIN SELECT RAISE(ABORT, 'Unchanged unique key'); END`);
    await node.db
      .run(sql`CREATE TEMP TRIGGER preserve_folder_id BEFORE UPDATE OF id ON folder
      BEGIN SELECT RAISE(ABORT, 'Unnecessary key rewrite'); END`);
  }

  async function expectTransferredLabels(node: AggregateNode | ServiceNode) {
    const durable = await node.snapshot({ authoritative: true });
    expect(durable.nodeIndex).toBe(1);
    expect(new Set(durable.resources)).toEqual(
      new Set(transfer.delta.upserted),
    );
    expect(new Set((await node.snapshot()).resources)).toEqual(
      new Set(durable.resources),
    );
  }

  /*
   * 1. Claim B's label in A before B releases it.
   * 2. Verify a genuine collision rolls back the final and every row.
   */
  it.effect(
    'Aggregate transfers a unique label to A before the update to B',
    () =>
      Effect.gen(function* () {
        const definition = makeAggregateSessionDefinition<ISystem>()({
          ...binding,
          aggregateName: 'labels',
          aggregateVersion: 1,
          claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
          models: { folder: folderV1 },
          contracts: {},
        });
        const storage = yield* openTestDb({});
        const context = yield* Effect.context<never>();
        const view = yield* Effect.promise(() =>
          makeAggregateNodeOptimisticView({
            sessionDefinition: definition,
            openMemory,
            runSync: Effect.runSyncWith(context),
          }),
        );
        const node = new AggregateNode(
          nodeDb(storage.db.$client),
          {
            identity: {
              ...identity,
              aggregateName: 'labels',
              aggregateVersion: 1,
              aggregateId: 'one',
              claims: { aggregateId: 'one' },
            },
            lock: makeAggregateSessionLock(definition),
          },
          view,
          definition,
        );
        yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
        yield* Effect.promise(async () => {
          await prepareTransfer(node);
          await node.initializeBaseline({ ...baseline, aggregateIndex: 0 });
          // 1 — Capture first so the same transfer reaches both SQLite databases.
          await node.snapshot();
          await node.receiveCommand({ ...transfer, aggregateIndex: 1 });
          await expectTransferredLabels(node);

          // 2 — Both rows try to keep the same new label in this final.
          await expect(
            node.receiveCommand({
              ...transfer,
              id: 'cmd_collision',
              aggregateIndex: 2,
              dispositionChainHash: '2'.repeat(64),
              delta: {
                upserted: [
                  { ...a, label: 'Duplicate' },
                  { ...b, label: 'Duplicate' },
                ],
                deleted: [],
              },
            }),
          ).rejects.toMatchObject({
            cause: {
              message: expect.stringContaining('UNIQUE constraint failed'),
            },
          });
          await expectTransferredLabels(node);
          expect((await node.synchronizationProgress()).metadata).toMatchObject(
            {
              aggregateIndex: 1,
              dispositionChainHash: transfer.dispositionChainHash,
            },
          );
        });
      }),
  );

  it.effect(
    'Service transfers a unique label to A before the update to B',
    () =>
      Effect.gen(function* () {
        const definition = makeServiceSessionDefinition({
          ...binding,
          serviceName: 'labels',
          serviceVersion: 1,
          claimsSchema: Schema.Struct({}),
          models: { folder: folderV1 },
          contracts: {},
        });
        const storage = yield* openTestDb({});
        const context = yield* Effect.context<never>();
        const view = yield* Effect.promise(() =>
          makeServiceNodeOptimisticView({
            sessionDefinition: definition,
            openMemory,
            runSync: Effect.runSyncWith(context),
          }),
        );
        const node = new ServiceNode(
          nodeDb(storage.db.$client),
          {
            identity: {
              ...identity,
              serviceName: 'labels',
              serviceVersion: 1,
              claims: {},
            },
            lock: makeServiceSessionLock(definition),
          },
          view,
          definition,
        );
        yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
        yield* Effect.promise(async () => {
          await prepareTransfer(node);
          await node.initializeBaseline({ ...baseline, serviceIndex: 0 });
          await node.snapshot();
          await node.receiveCommand({ ...transfer, serviceIndex: 1 });
          await expectTransferredLabels(node);
        });
      }),
  );
});
