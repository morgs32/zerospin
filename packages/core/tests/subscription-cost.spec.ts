import { readFileSync } from 'node:fs';

import { expect, it } from '@effect/vitest';
import { SQLITE_DONE, SQLITE_ROW } from '@livestore/wa-sqlite';
import SQLiteESMFactory from '@livestore/wa-sqlite/dist/wa-sqlite.mjs';
import { makeStandaloneWorkerRuntime } from '@zerospin/browser/StandaloneNode/makeStandaloneWorkerRuntime';
import { standaloneStorageKey } from '@zerospin/browser/StandaloneNode/standaloneIdentity';
import { AggregateNode } from '@zerospin/core/AggregateNode/AggregateNode';
import { makeAggregateNodeOptimisticView } from '@zerospin/core/AggregateNode/makeAggregateNodeOptimisticView';
import type { IAggregateNodeCommand } from '@zerospin/core/AggregateNode/types';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { installAggregateNodeView } from '@zerospin/core/aggregateSession/installAggregateNodeView';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import { stageAggregateSessionCommandTx } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommandTx/stageAggregateSessionCommandTx';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeAggregateContractRelease } from '@zerospin/core/contracts/make/makeAggregateContractRelease';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeServiceContractRelease } from '@zerospin/core/contracts/make/makeServiceContractRelease';
import type { IContractProgramInput } from '@zerospin/core/contracts/types';
import { makeInMemorySQLite3 } from '@zerospin/core/drizzle/make/makeInMemorySQLite3/makeInMemorySQLite3';
import type {
  ISqliteClient,
  ISqliteDrizzleDb,
} from '@zerospin/core/drizzle/types';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { modelRef } from '@zerospin/core/models/modelRef';
import type {
  IAggregateNodeDelivery,
  IServiceNodeDelivery,
} from '@zerospin/core/Node/types';
import type { IInstalledNodeView } from '@zerospin/core/Node/validateNodeDelivery';
import { makeServiceNodeOptimisticView } from '@zerospin/core/ServiceNode/makeServiceNodeOptimisticView';
import { ServiceNode } from '@zerospin/core/ServiceNode/ServiceNode';
import type { IServiceNodeCommand } from '@zerospin/core/ServiceNode/types';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { serviceSessionRepoDbConfig } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { stageServiceSessionCommandTx } from '@zerospin/core/serviceSession/stageServiceSessionCommandTx';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { makeLiveQuery } from '@zerospin/live-query/makeLiveQuery';
import { CuidFactory, primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { openTestDb } from '../../../tests/support/openTestDb.ts';

import { nodeDb, openReplica } from './nodeDb.ts';

const wasmBinary = readFileSync(
  new URL(import.meta.resolve('@livestore/wa-sqlite/dist/wa-sqlite.wasm')),
);
const draft = defineModel({ name: 'draft', abbreviation: 'dft' });
const models = {
  draft: makeModelVersion(draft, {
    version: 1,
    attributes: { subject: primitives.text() },
    indexes: [],
  }),
  attachment: makeModelVersion(
    defineModel({ name: 'attachment', abbreviation: 'att' }),
    {
      version: 1,
      attributes: {
        draftId: modelRef({
          model: draft,
          nullable: false,
          relation: 'draft',
          inverse: 'attachments',
        }),
      },
      indexes: [],
    },
  ),
};
const dates = { version: 1, createdAt: new Date(0), updatedAt: new Date(0) };
const edited = {
  ...dates,
  modelName: 'draft',
  id: 'dft_first' as const,
  subject: '',
};
const baseline = (count: number) => ({
  dispositionChainHash: '0'.repeat(64),
  resolvedThrough: 0,
  resources: [
    ...Array.from({ length: count }, (_, i) => ({
      ...edited,
      id: 'dft_other' + i,
    })),
    ...Array.from({ length: count }, (_, i) => ({
      ...dates,
      modelName: 'attachment',
      id: 'att_' + i,
      draftId: 'dft_other' + i,
    })),
  ],
});
const sessionId = 'sesn_editor' as const;
const binding = {
  systemName: 'mail',
  actorName: 'editor',
  actorVersion: 1,
  sessionName: 'compose',
} as const;
const identity = {
  ...binding,
  apiUrl: 'https://mail.example',
  publishableKey: 'pub_test',
  definitionHash: 'mail',
};
const operations = {
  create: models.draft.operations.create,
  update: models.draft.operations.update,
};
function writeSubject(evaluations: string[], action: 'create' | 'update') {
  return {
    version: 1,
    payload: { subject: primitives.text() },
    operations,
    program: Effect.fn('writeSubject')(function* (
      props: IContractProgramInput<
        { payload: { subject: string } },
        typeof operations
      >,
    ) {
      const { operations, payload } = props;
      evaluations.push(payload.subject);
      yield* operations[action]({ resourceId: edited.id, attributes: payload });
    }),
  } as const;
}
const admission = {
  pushIndex: 1,
  admission: { _tag: 'Admitted', id: 'cmd_first' },
} as const;
const peerFinal = {
  id: 'cmd_peer',
  commandName: 'create',
  failure: null,
  dispositionChainHash: 'e'.repeat(64),
  delta: {
    upserted: [{ ...edited, id: 'dft_peer', subject: 'Peer' }],
    deleted: [],
  },
} as const;
const firstFinal = {
  pushIndex: 1,
  id: 'cmd_first',
  commandName: 'create',
  failure: null,
  dispositionChainHash: '1'.repeat(64),
} as const;
const secondFinal = {
  pushIndex: 2,
  id: 'cmd_second',
  commandName: 'edit',
  failure: null,
  dispositionChainHash: '2'.repeat(64),
} as const;

function draftDelta(createdAt: Date, updatedAt: Date, subject: string) {
  return {
    upserted: [{ ...edited, createdAt, updatedAt, subject }],
    deleted: [],
  };
}

const openProjection = Effect.gen(function* () {
  const storage = yield* openTestDb({});
  const durable = storage.db.$client;
  const optimistic = yield* Effect.promise(() =>
    makeInMemorySQLite3(() => SQLiteESMFactory({ wasmBinary })),
  );
  const context = yield* Effect.context<never>();
  const projection = {
    openMemory: async () => optimistic,
    runSync: Effect.runSyncWith(context),
  };
  return { durable, optimistic, projection };
});

// Count SQLite work inside statements too. A keyed update can still scan a referencing table.
function observeSql(client: ISqliteClient) {
  const { sqlite3, db } = client;
  if (
    !('progress_handler' in sqlite3) ||
    typeof sqlite3.progress_handler !== 'function' ||
    !('sql' in sqlite3) ||
    typeof sqlite3.sql !== 'function'
  ) {
    throw new Error('SQLite VM counters unavailable');
  }
  let steps = 0,
    reads = 0,
    writes = 0;
  sqlite3.progress_handler(
    db,
    1,
    () => {
      steps++;
      return 0;
    },
    null,
  );
  const { sql: statementSql, step } = sqlite3;
  sqlite3.step = statement => {
    const result = step(statement);
    const mutation = /^\s*(?:insert|update|delete)/i.test(
      statementSql(statement),
    );
    if (result === SQLITE_ROW && !mutation) reads++;
    if (result === SQLITE_DONE && mutation) writes += sqlite3.changes(db);
    return result;
  };
  return () => {
    const counts = { steps, reads, writes };
    steps = reads = writes = 0;
    return counts;
  };
}

function observeSubscription<
  DELIVERY extends IAggregateNodeDelivery | IServiceNodeDelivery,
>(
  install: (input: {
    delivery: DELIVERY;
    installed?: IInstalledNodeView<DELIVERY>;
  }) => IInstalledNodeView<DELIVERY> | 'gap',
) {
  let installed: IInstalledNodeView<DELIVERY> | undefined;
  let next = Promise.withResolvers<DELIVERY>();
  return {
    sessionId,
    requests: () => [],
    async view(delivery: DELIVERY) {
      try {
        const result = install(
          installed ? { delivery, installed } : { delivery },
        );
        if (result === 'gap') throw new Error('Unexpected subscription gap');
        if (installed) next.resolve(delivery);
        installed = result;
      } catch (error) {
        if (installed) next.reject(error);
        throw error;
      }
    },
    async delivered() {
      const delivery = await next.promise;
      next = Promise.withResolvers<DELIVERY>();
      if (delivery._tag !== 'Delta') throw new Error('Unexpected resnapshot');
      return delivery.delta.upserted.length + delivery.delta.deleted.length;
    },
  };
}

function observeWork(
  durable: ISqliteClient,
  optimistic: ISqliteClient,
  db: ISqliteDrizzleDb,
  evaluations: string[],
) {
  return Effect.gen(function* () {
    expect(db.values(sql`PRAGMA foreign_key_list(attachment)`)).toHaveLength(1);
    durable.sqlite3.exec(
      durable.db,
      `
      CREATE TEMP TRIGGER preserve_key BEFORE UPDATE OF id ON draft
      BEGIN SELECT RAISE(ABORT, 'Unnecessary draft key rewrite'); END;
    `,
    );
    const notifications: string[] = [];
    for (const id of [edited.id, 'dft_other0'] as const) {
      const query = makeLiveQuery({
        client: db.$client,
        read: dependencies =>
          Effect.runSync(
            makeContractReadDb({ db, models, dependencies }).findFirst(
              models.draft,
              { where: { id: { eq: id } } },
            ),
          ),
      });
      const stop = query.subscribe();
      const unsubscribe = query.store.subscribe(({ data }) =>
        notifications.push(id + '=' + data?.subject),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          unsubscribe();
          stop();
        }),
      );
    }
    const storage = observeSql(durable);
    const prediction = observeSql(optimistic);
    const replica = observeSql(db.$client);
    return (rows: number) => ({
      durable: storage(),
      optimistic: prediction(),
      session: replica(),
      rows,
      evaluations: evaluations.splice(0),
      notifications: notifications.splice(0),
    });
  });
}

/*
 * 1. Subscribe to a Standalone producer with no pending work.
 * 2. Measure one automatic execution and the empty lookup as history grows.
 */
it.effect('Standalone drain skips the completed push prefix', () =>
  Effect.gen(function* () {
    // 1 — An empty contract isolates the cost of finding and retaining each final.
    const record = makeAggregateContractRelease(
      defineAggregateContract('record'),
      {
        version: 1,
        payload: {},
        program: () => Effect.void,
      },
    );
    const definition = makeAggregateSessionDefinition<ISystem>()({
      systemName: 'standalone',
      aggregateName: 'mailbox',
      aggregateVersion: 1,
      actorName: 'editor',
      actorVersion: 1,
      sessionName: 'compose',
      models: {},
      contracts: { record },
      claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
    });
    const { durable, projection } = yield* openProjection;
    const path = '/one';
    const claims = { aggregateId: 'one' };
    const runtime = makeStandaloneWorkerRuntime({
      sessionKey: yield* Effect.promise(() =>
        standaloneStorageKey(definition, path),
      ),
      execution: { sessionDefinition: definition },
      ownership: Promise.resolve(),
      openMemory: projection.openMemory,
      openStorage: async () => ({ db: nodeDb(durable), close: async () => {} }),
    });
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        await runtime.stop();
        await runtime.closeStorage();
      }),
    );
    const { node } = yield* Effect.promise(() =>
      runtime.attach({
        sessionName: definition.sessionName,
        pattern: path,
        path,
        claims,
      }),
    );
    const lastPushIndex = 33;
    const completed = Promise.withResolvers<void>();
    yield* Effect.promise(() =>
      node.subscribe({
        sessionId,
        requests: () => [],
        view: async delivery => {
          if (delivery.outcomeIndex === lastPushIndex) completed.resolve();
        },
      }),
    );
    yield* runtime.drainProgram();

    // 2 — Compare a single outstanding original after one and 32 completed pushes.
    const measure = observeSql(durable);
    const costs = [];
    for (let sessionIndex = 1; sessionIndex <= lastPushIndex; sessionIndex++) {
      yield* Effect.promise(() =>
        node.accept({
          aggregateName: definition.aggregateName,
          aggregateVersion: definition.aggregateVersion,
          aggregateId: claims.aggregateId,
          actorName: definition.actorName,
          actorVersion: definition.actorVersion,
          sessionName: definition.sessionName,
          id: null,
          nodeId: null,
          nodeIndex: null,
          pushIndex: null,
          sessionId,
          sessionIndex,
          kind: 'actor',
          commandName: 'record',
          contractVersion: 1,
          claims,
          payload: '{}',
          stagingOutcome: {
            result: null,
            completedAt: new Date(0).toISOString(),
          },
        }),
      );
      measure();
      yield* runtime.drainProgram();
      if (sessionIndex === 2 || sessionIndex === lastPushIndex) {
        const drain = measure();
        yield* runtime.drainProgram();
        costs.push({ drain, empty: measure() });
      }
    }
    yield* Effect.promise(() => completed.promise);
    expect(costs[1]).toEqual(costs[0]);
  }),
);

// Both commands replay over the peer change. B then replays locally over
// A's allocation and once on the Node when A resolves.
// B's different authoritative subject refreshes only the matching live query.
function expectIncrementalWork(costs: readonly unknown[]) {
  expect(costs[0]).toMatchObject([
    { rows: 0, evaluations: ['A'], notifications: ['dft_first=A'] },
    { rows: 0, evaluations: ['B'], notifications: ['dft_first=B'] },
    { rows: 1, evaluations: ['A', 'B'], notifications: [] },
    { rows: 1, evaluations: ['A', 'B'], notifications: [] },
    { rows: 1, evaluations: ['B'], notifications: [] },
    { rows: 0, evaluations: [], notifications: [] },
    { rows: 0, evaluations: ['B'], notifications: [] },
    { rows: 1, evaluations: [], notifications: ['dft_first=B!'] },
  ]);
  expect(costs[1]).toEqual(costs[0]);
}

/*
 * 1. Attach to small and large projections before counting ordinary SQL work.
 * 2. Stage create A and edit B, then install a peer change before either allocation.
 * 3. Admit A, then install each final and compare the work at each boundary.
 */
it.effect(
  'Aggregate edits cost the same with unrelated drafts and attachments',
  () =>
    Effect.gen(function* () {
      const costs = [];
      for (const count of [1, 512]) {
        // 1 — The initial snapshot includes all selected resources.
        const evaluations: string[] = [];
        const create = makeAggregateContractRelease(
          defineAggregateContract('create'),
          writeSubject(evaluations, 'create'),
        );
        const edit = makeAggregateContractRelease(
          defineAggregateContract('edit'),
          writeSubject(evaluations, 'update'),
        );
        const aggregate = {
          aggregateName: 'mailbox',
          aggregateVersion: 1,
        } as const;
        const definition = makeAggregateSessionDefinition<ISystem>()({
          ...binding,
          ...aggregate,
          models,
          contracts: { create, edit },
          claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
        });
        const { durable, optimistic, projection } = yield* openProjection;
        const db = yield* openReplica(
          models,
          aggregateSessionRepoDbConfig.tables,
        );
        const view = yield* Effect.promise(() =>
          makeAggregateNodeOptimisticView({
            sessionDefinition: definition,
            ...projection,
          }),
        );
        const bound = {
          ...identity,
          ...aggregate,
          aggregateId: 'one',
          claims: { aggregateId: 'one' },
        };
        const node = new AggregateNode(
          nodeDb(durable),
          {
            identity: bound,
            lock: makeAggregateSessionLock(definition),
          },
          view,
          definition,
        );
        yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
        const stream = observeSubscription<IAggregateNodeDelivery>(input =>
          Effect.runSync(
            installAggregateNodeView({ db, definition, sessionId, ...input }),
          ),
        );
        yield* Effect.promise(async () => {
          await node.initializeConnectedStorage();
          await node.initializeBaseline({
            ...baseline(count),
            aggregateIndex: 0,
          });
          await node.subscribe(stream);
        });
        const initialized = yield* makeInitializedAggregateSession({
          sessionDefinition: definition,
          db,
          admitted: { ...bound, sessionId },
        });

        // 2 — Measure local staging separately from retention and installation.
        const record = yield* observeWork(durable, optimistic, db, evaluations);
        const commands: IAggregateNodeCommand[] = [];
        const phases = [];
        for (const [contractName, contract, subject] of [
          ['create', create, 'A'],
          ['edit', edit, 'B'],
        ] as const) {
          yield* stageAggregateSessionCommandTx(db, {
            initialized,
            contractName,
            contract,
            payload: { subject },
            onCommandStaged: command => commands.push(command),
          });
          phases.push(record(0));
        }
        // A peer changes another draft while both predictions are still local.
        yield* Effect.promise(() =>
          node.receiveCommand({ ...peerFinal, aggregateIndex: 1 }),
        );
        phases.push(record(yield* Effect.promise(stream.delivered)));
        for (const command of commands) {
          yield* Effect.promise(() => node.accept(command));
          phases.push(record(yield* Effect.promise(stream.delivered)));
        }

        // 3 — A resolves under B. Only the final for B changes the visible subject.
        yield* Effect.promise(async () => {
          expect(await node.nextPush()).toMatchObject({ pushIndex: 1 });
          await node.admitted(admission);
          expect(await node.synchronizationProgress()).toMatchObject({
            metadata: { admittedThroughPushIndex: 1 },
            outcomeIndex: 0,
          });
          phases.push(record(await stream.delivered()));
          const createdAt = new Date(commands[0]!.stagingOutcome.completedAt);
          await node.receiveCommand({
            ...firstFinal,
            delta: draftDelta(createdAt, createdAt, 'A'),
            aggregateIndex: 2,
          });
          phases.push(record(await stream.delivered()));
          await node.receiveCommand({
            ...secondFinal,
            delta: draftDelta(
              createdAt,
              new Date(commands[1]!.stagingOutcome.completedAt),
              'B!',
            ),
            aggregateIndex: 3,
          });
          phases.push(record(await stream.delivered()));
        });
        costs.push(phases);
      }
      expectIncrementalWork(costs);
    }).pipe(Effect.provideService(CuidFactory, () => Effect.succeed('edit'))),
);

/*
 * 1. Attach to small and large projections before counting ordinary SQL work.
 * 2. Stage create A and edit B, then install a peer change before either allocation.
 * 3. Admit A, then install each final and compare the work at each boundary.
 */
it.effect(
  'Service edits cost the same with unrelated drafts and attachments',
  () =>
    Effect.gen(function* () {
      const costs = [];
      for (const count of [1, 512]) {
        // 1 — The initial snapshot includes all selected resources.
        const evaluations: string[] = [];
        const create = makeServiceContractRelease(
          defineServiceContract('create'),
          writeSubject(evaluations, 'create'),
        );
        const edit = makeServiceContractRelease(
          defineServiceContract('edit'),
          writeSubject(evaluations, 'update'),
        );
        const service = { serviceName: 'mailbox', serviceVersion: 1 } as const;
        const definition = makeServiceSessionDefinition({
          ...binding,
          ...service,
          models,
          contracts: { create, edit },
          claimsSchema: Schema.Struct({}),
        });
        const { durable, optimistic, projection } = yield* openProjection;
        const db = yield* openReplica(
          models,
          serviceSessionRepoDbConfig.tables,
        );
        const view = yield* Effect.promise(() =>
          makeServiceNodeOptimisticView({
            sessionDefinition: definition,
            ...projection,
          }),
        );
        const bound = { ...identity, ...service, claims: {} };
        const node = new ServiceNode(
          nodeDb(durable),
          {
            identity: bound,
            lock: makeServiceSessionLock(definition),
          },
          view,
          definition,
        );
        yield* Effect.addFinalizer(() => Effect.promise(() => node.close()));
        const stream = observeSubscription<IServiceNodeDelivery>(input =>
          Effect.runSync(
            installServiceNodeView({ db, definition, sessionId, ...input }),
          ),
        );
        yield* Effect.promise(async () => {
          await node.initializeConnectedStorage();
          await node.initializeBaseline({
            ...baseline(count),
            serviceIndex: 0,
          });
          await node.subscribe(stream);
        });

        // 2 — Measure local staging separately from retention and installation.
        const record = yield* observeWork(durable, optimistic, db, evaluations);
        const phases = [];
        const commands: IServiceNodeCommand[] = [];
        for (const [contract, subject] of [
          [create, 'A'],
          [edit, 'B'],
        ] as const) {
          const { command } = yield* stageServiceSessionCommandTx({
            db,
            definition,
            contract,
            sessionId,
            claims: {},
            payload: { subject },
          });
          commands.push(command);
          phases.push(record(0));
        }
        // A peer changes another draft while both predictions are still local.
        yield* Effect.promise(() =>
          node.receiveCommand({ ...peerFinal, serviceIndex: 1 }),
        );
        phases.push(record(yield* Effect.promise(stream.delivered)));
        for (const command of commands) {
          yield* Effect.promise(() => node.accept(command));
          phases.push(record(yield* Effect.promise(stream.delivered)));
        }

        // 3 — A resolves under B. Only the final for B changes the visible subject.
        yield* Effect.promise(async () => {
          expect(await node.nextPush()).toMatchObject({ pushIndex: 1 });
          await node.admitted(admission);
          expect(await node.synchronizationProgress()).toMatchObject({
            metadata: { admittedThroughPushIndex: 1 },
            outcomeIndex: 0,
          });
          phases.push(record(await stream.delivered()));
          const createdAt = new Date(commands[0]!.stagingOutcome.completedAt);
          await node.receiveCommand({
            ...firstFinal,
            delta: draftDelta(createdAt, createdAt, 'A'),
            serviceIndex: 2,
          });
          phases.push(record(await stream.delivered()));
          await node.receiveCommand({
            ...secondFinal,
            delta: draftDelta(
              createdAt,
              new Date(commands[1]!.stagingOutcome.completedAt),
              'B!',
            ),
            serviceIndex: 3,
          });
          phases.push(record(await stream.delivered()));
        });
        costs.push(phases);
      }
      expectIncrementalWork(costs);
    }).pipe(Effect.provideService(CuidFactory, () => Effect.succeed('edit'))),
);
