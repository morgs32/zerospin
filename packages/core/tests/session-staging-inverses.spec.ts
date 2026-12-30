import { describe, expect, it } from '@effect/vitest';
import { makeMockAggregateSession } from '@zerospin/browser/makeMockAggregateSession';
import { makeMockServiceSession } from '@zerospin/browser/makeMockServiceSession';
import { makeSessionLifecycle } from '@zerospin/browser/makeSessionLifecycle';
import { makeSessionLifetime } from '@zerospin/browser/sessionLifecycle/SessionLifetime';
import { makeCommittedContractReads } from '@zerospin/browser/StandaloneNode/makeCommittedContractReads';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { defineAggregate } from '@zerospin/core/aggregate/defineAggregate';
import {
  makeAggregate,
  upgradeAggregate,
} from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { makeInitializedAggregateSession } from '@zerospin/core/aggregateSession/makeInitializedAggregateSession';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { stageAggregateSessionCommandTx } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommandTx/stageAggregateSessionCommandTx';
import type { IAggregateCommandSession } from '@zerospin/core/aggregateSession/types';
import {
  applyDeferredOperationTx,
  applyOperationTx,
} from '@zerospin/core/contracts/applyOperationTx';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { defineServiceContract } from '@zerospin/core/contracts/defineServiceContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeContractReadDb } from '@zerospin/core/contracts/make/makeContractReadDb';
import { makeAggregateContractExtension } from '@zerospin/core/contracts/makeAggregateContractExtension';
import { makeCommandOperation } from '@zerospin/core/contracts/makeCommandOperation';
import { operationCodecs } from '@zerospin/core/contracts/operationCodecs';
import { prepareAggregateInvocation } from '@zerospin/core/contracts/prepare/prepareAggregateInvocation';
import { prepareServiceInvocation } from '@zerospin/core/contracts/prepare/prepareServiceInvocation';
import { makeTx, rehearse } from '@zerospin/core/drizzle/make/makeTx';
import {
  subscribeToRowChanges,
  type IRowChanges,
} from '@zerospin/core/drizzle/rowChanges';
import type { ISqliteDrizzleDb } from '@zerospin/core/drizzle/types';
import { withSavepoint } from '@zerospin/core/drizzle/withSavepoint';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModel } from '@zerospin/core/models/make/makeModel';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { modelRef } from '@zerospin/core/models/modelRef';
import { makePredicateDependencies } from '@zerospin/core/models/reads/predicateDependencies';
import { defineService } from '@zerospin/core/service/defineService';
import {
  makeService,
  upgradeService,
} from '@zerospin/core/service/make/makeService';
import { installServiceNodeView } from '@zerospin/core/serviceSession/installServiceNodeView';
import { makeServiceSessionDefinition } from '@zerospin/core/serviceSession/make/makeServiceSessionDefinition';
import { serviceSessionRepoDbConfig } from '@zerospin/core/serviceSession/serviceSessionRepoTables';
import { stageServiceSessionCommandTx } from '@zerospin/core/serviceSession/stageServiceSessionCommandTx';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import { makeSessionFailureReporter } from '@zerospin/core/sessionFailure/makeSessionFailureReporter';
import type { ISessionLifecycleState } from '@zerospin/core/sessionFailure/types';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { SystemSpecSchema } from '@zerospin/core/system/SystemSpecSchema';
import type { ISystem } from '@zerospin/core/system/types';
import { makeSystemHarness } from '@zerospin/core/testing/systemHarness/makeSystemHarness';
import { makeZerospinError } from '@zerospin/error';
import { makeTelemetryCollector } from '@zerospin/logger';
import { CuidFactory, primitives } from '@zerospin/shapes';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as ManagedRuntime from 'effect/ManagedRuntime';
import * as Schema from 'effect/Schema';
import * as SchemaGetter from 'effect/SchemaGetter';
import { vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { catalogSessionDefinition } from '../../../examples/shopping/src/zerospin/catalogSessionDefinition.ts';
import { gameSessionDefinition } from '../../../examples/tic-tac-toe/src/gameSessionDefinition.ts';
import { allowOnlyLocalSqliteWasm } from '../../../tests/support/allowOnlyLocalSqliteWasm.ts';
import { openMemory, openTestDb } from '../../../tests/support/openTestDb.ts';

import { messageV1 } from './fixtures/messageV1.ts';
import { nodeDb, openReplica } from './nodeDb.ts';

const folder = defineModel({ name: 'folder', abbreviation: 'fld' });
const folderV1 = makeModel({
  definition: folder,
  version: 1,
  attributes: { label: primitives.text() },
  indexes: [{ name: 'unique_folder_label', columns: ['label'], unique: true }],
});
const entryV1 = makeModel({
  definition: defineModel({ name: 'entry', abbreviation: 'ent' }),
  version: 1,
  attributes: {
    folderId: modelRef({
      model: folder,
      nullable: false,
      relation: 'folder',
      inverse: 'entries',
    }),
    note: primitives.text({ nullable: true }),
    details: primitives.json({
      schema: Schema.Struct({
        labels: Schema.Array(Schema.String),
        enabled: Schema.Boolean,
      }),
    }),
  },
  indexes: [],
});
const models = { folder: folderV1, entry: entryV1 };
const createdAt = new Date('2020-01-02T03:04:05.000Z');
const updatedAt = new Date('2020-02-03T04:05:06.000Z');
const originalEntry = {
  id: 'ent_one' as const,
  createdAt,
  updatedAt,
  folderId: 'fld_old' as const,
  note: null,
  details: { labels: ['first', '雪'], enabled: true },
};
const genesisHash = '0'.repeat(64);

describe('Model write failures', () => {
  it.effect.each([
    {
      code: 'operation-unique-conflict',
      operation: {
        model: folderV1,
        modelVersion: 1,
        operationName: 'create',
        resourceId: 'fld_duplicate',
        body: { attributes: { label: 'Taken' } },
      },
    },
    {
      code: 'operation-row-not-found',
      operation: {
        model: folderV1,
        modelVersion: 1,
        operationName: 'update',
        resourceId: 'fld_missing',
        body: { attributes: { label: 'Edited' } },
      },
    },
    {
      code: 'operation-referential-integrity-failed',
      operation: {
        model: entryV1,
        modelVersion: 1,
        operationName: 'create',
        resourceId: 'ent_orphan',
        body: {
          attributes: {
            folderId: 'fld_missing',
            note: null,
            details: originalEntry.details,
          },
        },
      },
    },
  ] as const)(
    'returns $code through the asynchronous Node database',
    ({ code, operation }) =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb(models);
        db.insert(folderV1.drizzleSchema)
          .values(
            yield* folderV1.table.encodeRow({
              id: 'fld_first',
              label: 'Taken',
              createdAt,
              updatedAt,
            }),
          )
          .run();
        const failure = yield* Effect.flip(
          applyOperationTx({
            tx: nodeDb(db.$client),
            operation,
            appliedAt: updatedAt,
          }),
        );
        expect(failure.code).toBe(code);
        expect(db.select().from(folderV1.drizzleSchema).all()).toMatchObject([
          { id: 'fld_first', label: 'Taken' },
        ]);
        expect(db.select().from(entryV1.drizzleSchema).all()).toEqual([]);
      }),
  );

  it.effect(
    'keeps a framework uniqueness failure during a model write on the defect channel',
    () =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb(models);
        db.run(sql`CREATE TABLE audit (id TEXT PRIMARY KEY)`);
        db.run(sql`INSERT INTO audit VALUES ('existing')`);
        db.run(sql`CREATE TRIGGER audit_folder AFTER INSERT ON folder
        BEGIN INSERT INTO audit VALUES ('existing'); END`);
        const exit = yield* makeTx('insertAuditedFolder')(function* (tx) {
          yield* applyOperationTx({
            tx,
            operation: {
              model: folderV1,
              modelVersion: 1,
              operationName: 'create',
              resourceId: 'fld_one',
              body: {
                attributes: { label: 'UNIQUE constraint failed: folder.label' },
              },
            },
            appliedAt: updatedAt,
          });
        })(db).pipe(Effect.exit);
        if (Exit.isSuccess(exit)) {
          throw new Error('Expected the audit write to fail');
        }
        expect(exit.cause.reasons).toMatchObject([
          {
            _tag: 'Die',
            defect: {
              cause: { message: 'UNIQUE constraint failed: audit.id' },
            },
          },
        ]);
        expect(db.select().from(folderV1.drizzleSchema).all()).toEqual([]);
      }),
  );
});

describe('Committed model notifications', () => {
  it.effect(
    'matches only committed operations and widens ranges and relations to their models',
    () =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb(models);
        const missing = makePredicateDependencies();
        const range = makePredicateDependencies();
        const relation = makePredicateDependencies();
        const absent = yield* Effect.exit(
          makeContractReadDb({
            db,
            models,
            dependencies: missing,
          }).findFirstOrThrow(folderV1, { where: { label: 'Bob' } }),
        );
        expect(Exit.findErrorOption(absent)).toMatchObject({
          value: { code: 'row-not-found' },
        });
        yield* makeContractReadDb({ db, models, dependencies: range }).findMany(
          folderV1,
          { where: { label: { gt: 'Z' } } },
        );
        yield* makeContractReadDb({
          db,
          models,
          dependencies: relation,
        }).findMany(entryV1, { where: { folder: false } });

        const rows: IRowChanges[] = [];
        const tables = vi.fn();
        const stopRows = subscribeToRowChanges(db, changes =>
          rows.push(changes),
        );
        const stopTables = db.$client.subscribeToTableChanges(tables);
        const operation = {
          model: folderV1,
          modelVersion: 1,
          operationName: 'create',
          resourceId: 'fld_one',
          body: { attributes: { label: 'Bob' } },
        } as const;
        const write = makeTx('commitFolder')(function* (tx, rollback: boolean) {
          const discarded = yield* Effect.exit(
            withSavepoint({
              tx,
              program: ({ tx }) =>
                Effect.gen(function* () {
                  yield* applyOperationTx({
                    tx,
                    operation,
                    appliedAt: createdAt,
                  });
                  return yield* Effect.fail('rollback-to-savepoint');
                }),
            }),
          );
          expect(Exit.findErrorOption(discarded)).toMatchObject({
            value: 'rollback-to-savepoint',
          });
          yield* withSavepoint({
            tx,
            program: ({ tx }) =>
              applyDeferredOperationTx({
                tx,
                operation: {
                  ...operation,
                  body: { attributes: { label: 'Carol' } },
                },
                appliedAt: createdAt,
              }),
          });
          expect(rows).toHaveLength(0);
          expect(tables).not.toHaveBeenCalled();
          if (rollback) return yield* Effect.fail('rollback');
        });
        const rolledBack = yield* Effect.exit(write(db, true));
        expect(Exit.findErrorOption(rolledBack)).toMatchObject({
          value: 'rollback',
        });
        yield* write(db, false);
        stopRows();
        stopTables();
        expect(tables).toHaveBeenCalledTimes(1);
        expect(rows).toHaveLength(1);
        expect(missing.matches(rows[0]!)).toBe(false);
        expect(
          missing.matches(new Map([['folder', [{ after: { label: 'Bob' } }]]])),
        ).toBe(true);
        expect(range.matches(rows[0]!)).toBe(true);
        expect(relation.matches(rows[0]!)).toBe(true);
      }),
  );
});

const oldFolder = {
  modelName: 'folder',
  version: 1,
  id: 'fld_old' as const,
  label: 'Old',
  createdAt,
  updatedAt,
};
const newFolder = { ...oldFolder, id: 'fld_new' as const, label: 'New' };
const move = {
  resourceId: originalEntry.id,
  property: 'folderId',
  prevId: oldFolder.id,
  nextId: newFolder.id,
} as const;
const withCuidFactory = Effect.provideService(CuidFactory, () =>
  Effect.succeed('staging'),
);

function observeCodec() {
  const calls = { encodes: 0, decodes: 0 };
  const codec = Schema.String.pipe(
    Schema.decodeTo(Schema.String, {
      decode: SchemaGetter.transform(value => {
        calls.decodes++;
        return `${value}!`;
      }),
      encode: SchemaGetter.transform(value => {
        calls.encodes++;
        return value.slice(0, -1);
      }),
    }),
  );
  return { calls, codec };
}

const sessionId = 'sesn_entries';
const member = {
  actorName: 'member',
  actorVersion: 1,
  sessionName: 'entries',
} as const;
const aggregate = {
  aggregateId: 'staging',
  aggregateName: 'staging',
  aggregateVersion: 1,
} as const;
const admitted = {
  sessionId,
  aggregateId: 'staging',
  actorName: 'member',
  actorVersion: 1,
  claims: {
    aggregateId: 'staging',
    identity: { userId: 'member' },
    projection: {},
    identityBindings: {},
  },
} as const;
const entriesSession = {
  systemName: 'staging',
  aggregateName: 'staging',
  aggregateVersion: 1,
  ...member,
  models,
} as const;
const readOnlyEntries = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ userId: primitives.text() }),
  ...entriesSession,
  contracts: {},
});

describe('Standalone committed contract reads', () => {
  const openReads = Effect.acquireRelease(
    Effect.promise(() =>
      makeCommittedContractReads({
        sessionDefinition: readOnlyEntries,
        openMemory,
      }),
    ),
    reads => Effect.sync(() => reads.close()),
  );

  it.effect('rejects suspension during authoritative evaluation', () =>
    Effect.gen(function* () {
      const reads = yield* openReads;
      const exit = yield* Effect.exit(
        reads.withContractReads(() => Effect.promise(() => Promise.resolve(1))),
      );
      expect(Exit.findErrorOption(exit)).toMatchObject({
        value: { code: 'program-must-be-synchronous' },
      });
    }),
  );

  it.effect(
    'preserves row selection across an update and a reload from the same rows',
    () =>
      Effect.gen(function* () {
        const reads = yield* openReads;
        reads.replace([oldFolder, newFolder]);
        const first = () =>
          reads.withContractReads(db => db.findFirst(folderV1));
        const renamed = { ...oldFolder, label: 'Renamed' };
        reads.apply({ upserted: [renamed], deleted: [] });
        const warm = yield* first();
        reads.replace([renamed, newFolder]);
        expect(warm).toBeDefined();
        expect(warm?.id).toBe((yield* first())?.id);
      }),
  );
});

describe('Aggregate predecessor validation', () => {
  const definition = defineAggregate({ name: 'lineage' });
  const props = { models: { folder: folderV1 }, actors: {} };
  const first = makeAggregate({ definition, ...props, version: 2 });
  const successor = { ...props, version: 3, branchFrom: first } as const;
  const name = 'lineage';

  const missing = 'Aggregate lineage@3 must name a predecessor';
  const incompatible = 'must bind the same model names and versions';
  const disconnected = makeAggregate({ definition, ...props, version: 3 });
  const mismatched = upgradeAggregate({
    ...successor,
    models: { folder: null },
  });
  for (const [reason, third, field] of [
    [missing, disconnected, 'branchFrom'],
    [incompatible, mismatched, 'folder'],
  ] as const) {
    it(`authored successor ${reason}`, () => {
      const releases = { 2: first, 3: third };
      expect(() =>
        makeSystem({ name, aggregates: { lineage: { releases } } }),
      ).toThrow(reason);
    });
    it(`serialized successor ${reason}`, () => {
      const releases = {
        2: first,
        3: upgradeAggregate({ ...successor }),
      };
      const spec = makeSystemSpec({
        system: makeSystem({ name, aggregates: { lineage: { releases } } }),
      });
      expect(Schema.is(SystemSpecSchema)(spec)).toBe(true);
      const serialized = spec.aggregates.lineage!.releases[3]!;
      Reflect.deleteProperty(
        field === 'folder' ? serialized.models : serialized,
        field,
      );
      expect(() => Schema.decodeUnknownSync(SystemSpecSchema)(spec)).toThrow(
        reason,
      );
    });
  }
});

describe('Native transaction rehearsal', () => {
  it.effect('discards successful writes', () =>
    Effect.gen(function* () {
      const { db } = yield* openTestDb(models);
      const row = yield* folderV1.table.encodeRow(oldFolder);
      yield* rehearse(db, tx =>
        Effect.sync(() => tx.insert(folderV1.drizzleSchema).values(row).run()),
      );
      expect(db.select().from(folderV1.drizzleSchema).all()).toEqual([]);
    }),
  );

  it.effect(
    'rolls back writes while preserving both reasons for rejection',
    () =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb(models);
        const row = yield* folderV1.table.encodeRow(oldFolder);
        const evaluationFailure = new Error('evaluation rejected');
        const cleanupDefect = new Error('cleanup defect');
        const rejectedCause = Cause.combine(
          Cause.fail(evaluationFailure),
          Cause.die(cleanupDefect),
        );
        const rejected = yield* rehearse(db, tx =>
          Effect.gen(function* () {
            tx.insert(folderV1.drizzleSchema).values(row).run();
            return yield* Effect.failCause(rejectedCause);
          }),
        ).pipe(Effect.exit);
        if (Exit.isSuccess(rejected)) throw new Error('Expected rejection');
        const [failure, defect] = rejected.cause.reasons;
        expect(rejected.cause.reasons).toHaveLength(2);
        expect(failure && Cause.isFailReason(failure) && failure.error).toBe(
          evaluationFailure,
        );
        expect(defect && Cause.isDieReason(defect) && defect.defect).toBe(
          cleanupDefect,
        );
        expect(db.select().from(folderV1.drizzleSchema).all()).toEqual([]);
      }),
  );

  it.effect.each(['rehearse', 'makeTx'])(
    '%s reports failed rollback together with its original evaluation failure',
    operation =>
      Effect.gen(function* () {
        const { db } = yield* openTestDb(models);
        const statements = db.$client.sqlite3.statements;
        const rollbackFailure = new Error('rollback refused');
        const intercepted = vi
          .spyOn(db.$client.sqlite3, 'statements')
          .mockImplementation((connection, statementSql, options) => {
            if (statementSql.trim().toLowerCase() === 'rollback') {
              throw rollbackFailure;
            }
            return statements(connection, statementSql, options);
          });
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            intercepted.mockRestore();
            db.$client.sqlite3.exec(db.$client.db, 'ROLLBACK;');
          }),
        );
        const failure = Effect.fail(new Error('evaluation rejected'));
        // A failed rollback cannot authorize a retry in another Archive.
        const mapFailure = vi.fn(() => makeZerospinError('storage-full'));
        const rejected = yield* Effect.exit(
          operation === 'rehearse'
            ? rehearse(db, () => failure)
            : makeTx(
                'rejectWrite',
                mapFailure,
              )(function* () {
                return yield* failure;
              })(db),
        );
        expect(mapFailure).not.toHaveBeenCalled();
        if (Exit.isSuccess(rejected)) {
          throw new Error('Expected rollback failure');
        }
        expect(Cause.squash(rejected.cause)).toMatchObject({
          code: 'drizzle-transaction-failed',
          cause: expect.stringContaining('rollback refused'),
        });
        expect(Cause.squash(rejected.cause)).toMatchObject({
          cause: expect.stringContaining('evaluation rejected'),
        });
      }),
  );
});

const progress = {
  lastSessionIndex: 0,
  afterNodeIndex: 0,
  dispositionChainHash: genesisHash,
};
const aggregateMetadata = {
  ...progress,
  sessionId,
  aggregateIndex: 0,
} as const;
const lastIndex = Number.MAX_SAFE_INTEGER - 1;
const invalid = 'session-index-invalid';
const invalidPositions = [
  ['missing metadata', [], 'session-metadata-missing'],
  ['zero successor', [-1], invalid],
  ['fractional successor', [0.5], invalid],
  ['exhaustion', [lastIndex], invalid],
  ['unsafe successor', [Number.MAX_SAFE_INTEGER], invalid],
] as const;
const moveThenDelete = {
  version: 1,
  models: {
    folder: { model: folderV1, fields: ['label'] },
    entry: { model: entryV1, fields: ['folderId'] },
  },
  operations: {
    move: entryV1.operations.move,
    remove: entryV1.operations.delete,
  },
} as const;
const label = primitives.text({ defaultValue: 'untitled' });
const expectedOriginal = {
  id: null,
  nodeId: null,
  nodeIndex: null,
  pushIndex: null,
  kind: 'actor',
  commandName: 'moveThenDelete',
  contractVersion: 1,
  ...member,
  sessionId,
  sessionIndex: lastIndex,
};
const movedEntry = {
  ...originalEntry,
  modelName: 'entry',
  version: 1,
  folderId: newFolder.id,
};
const entryIdentity = {
  modelName: 'entry',
  modelVersion: 1,
  resourceId: originalEntry.id,
};
const expectedGuardRead = {
  entry: { id: originalEntry.id, folderId: oldFolder.id },
  folder: { id: oldFolder.id, label: 'Old' },
};

function readGraph(db: ISqliteDrizzleDb) {
  return {
    folders: db.select().from(folderV1.drizzleSchema).all(),
    entries: db.select().from(entryV1.drizzleSchema).all(),
  };
}

function failJournalAfterCommit(db: ISqliteDrizzleDb) {
  const events: string[] = [];
  const stop = db.$client.subscribeToTableChanges(() => events.push('tables'));
  const onCommandStaged = vi.fn<(original: unknown) => void>(() => {
    db.$client.sqlite3.exec(db.$client.db, 'BEGIN IMMEDIATE; ROLLBACK;');
    events.push('journal');
    throw new Error('Journal unavailable');
  });
  return { events, stop, onCommandStaged };
}

describe('Aggregate Session staging', () => {
  const { commands, sessionMetadata } = aggregateSessionRepoDbConfig.schema;
  const read = (db: ISqliteDrizzleDb) => ({
    ...readGraph(db),
    commands: db.select().from(commands).all(),
    metadata: db.select().from(sessionMetadata).all(),
  });

  const open = Effect.gen(function* () {
    const db = yield* openReplica(models, aggregateSessionRepoDbConfig.tables);
    const { codec, calls } = observeCodec();
    const observations: unknown[] = [];
    const contract = makeContract({
      definition: defineAggregateContract('moveThenDelete'),
      ...moveThenDelete,
      payload: { label, token: primitives.json({ schema: codec }) },
      guard: Effect.fn(function* ({ db, payload }) {
        observations.push({
          payload,
          ...calls,
          entry: yield* db.findFirst(entryV1),
          folder: yield* db.findFirst(folderV1, {
            where: { id: oldFolder.id },
          }),
        });
      }),
      program: Effect.fn(function* ({ operations }) {
        yield* operations.move(move);
        yield* operations.remove({ resourceId: originalEntry.id });
      }),
    });
    const sessionDefinition = makeAggregateSessionDefinition<ISystem>()({
      identity: makeIdentity({ userId: primitives.text() }),
      ...entriesSession,
      contracts: { moveThenDelete: contract },
    });
    for (const folder of [oldFolder, newFolder]) {
      db.insert(folderV1.drizzleSchema)
        .values(yield* folderV1.table.encodeRow(folder))
        .run();
    }
    db.insert(entryV1.drizzleSchema)
      .values(yield* entryV1.table.encodeRow(originalEntry))
      .run();
    return { db, sessionDefinition, observations, contract };
  });

  const openInitialized = Effect.gen(function* () {
    const fixture = yield* open;
    const { db, sessionDefinition } = fixture;
    db.insert(sessionMetadata).values(aggregateMetadata).run();
    const claims = { ...admitted.claims };
    const initialized = yield* makeInitializedAggregateSession({
      db,
      sessionDefinition,
      admitted: { ...admitted, claims },
    });
    return { ...fixture, initialized, claims };
  });
  const input = {
    contractName: 'moveThenDelete',
    payload: { token: 'value!' },
  };
  for (const [field, changed, code, metadata = [aggregateMetadata]] of [
    ['missing metadata', {}, 'session-metadata-missing', []],
    [
      'Session ID',
      { sessionId: 'sesn_other' },
      'session-snapshot-identity-conflict',
    ],
    ['Actor name', { actorName: 'other' }, 'session-actor-mismatch'],
    ['Actor version', { actorVersion: 2 }, 'session-actor-mismatch'],
    ['claims', { claims: {} }, 'command-claims-invalid'],
  ] as const) {
    it.effect(`refuses initialization with invalid ${field}`, () =>
      Effect.gen(function* () {
        const { db, sessionDefinition } = yield* open;
        for (const row of metadata) {
          db.insert(sessionMetadata).values(row).run();
        }
        const before = read(db);
        const refused = yield* makeInitializedAggregateSession({
          db,
          sessionDefinition,
          admitted: { ...admitted, ...changed },
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
        expect(read(db)).toEqual(before);
      }),
    );
  }
  it.effect.each([
    { reason: 'absent', contract: undefined },
    {
      reason: 'substituted',
      contract: makeContract({
        definition: defineAggregateContract('moveThenDelete'),
        version: 1,
        payload: {},
      }),
    },
  ])('refuses the $reason contract before evaluation', ({ contract }) =>
    Effect.gen(function* () {
      const { db, initialized, observations } = yield* openInitialized;
      const onCommandStaged = vi.fn();
      const before = read(db);
      const refused = yield* stageAggregateSessionCommandTx(db, {
        initialized,
        ...input,
        contract,
        onCommandStaged,
      }).pipe(withCuidFactory, Effect.exit);
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'contract-not-found' },
      });
      expect(observations).toEqual([]);
      expect(onCommandStaged).not.toHaveBeenCalled();
      expect(read(db)).toEqual(before);
    }),
  );

  for (const [reason, positions, code] of [
    ...invalidPositions,
    ['duplicate metadata', [0, 0], 'session-metadata-missing'],
  ] as const) {
    it.effect(`rolls back move and deletion on ${reason}`, () =>
      Effect.gen(function* () {
        const { db, contract, initialized, observations } =
          yield* openInitialized;

        db.delete(sessionMetadata).run();
        for (const [i, lastSessionIndex] of positions.entries()) {
          db.insert(sessionMetadata)
            .values({
              ...aggregateMetadata,
              sessionId: i === 0 ? sessionId : 'sesn_extra',
              lastSessionIndex,
            })
            .run();
        }
        const before = read(db);
        const onCommandStaged = vi.fn();
        const refused = yield* stageAggregateSessionCommandTx(db, {
          initialized,
          ...input,
          contract,
          onCommandStaged,
        }).pipe(withCuidFactory, Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
        expect(observations).toHaveLength(1);
        expect(onCommandStaged).not.toHaveBeenCalled();
        expect(read(db)).toEqual(before);
      }),
    );
  }
  it.effect(
    'retains both inverses after the last allocation and a failed journal write',
    () =>
      Effect.gen(function* () {
        const { db, contract, initialized, claims, observations } =
          yield* openInitialized;
        db.update(sessionMetadata)
          .set({ lastSessionIndex: lastIndex - 1 })
          .run();
        Reflect.set(claims, 'aggregateId', 'other');
        Reflect.set(initialized.claims, 'aggregateId', 'other');
        expect(initialized.claims).toEqual(admitted.claims);
        Reflect.set(initialized.encodedClaims, 'aggregateId', 'other');
        const before = readGraph(db);
        const { events, stop, onCommandStaged } = failJournalAfterCommit(db);
        const staged = yield* stageAggregateSessionCommandTx(db, {
          initialized,
          ...input,
          contract,
          onCommandStaged,
        }).pipe(withCuidFactory);
        stop();
        const payload = { label: 'untitled', token: 'value!' };
        expect(observations).toEqual([
          // JSON input validation and journal encoding both precede the guard.
          { ...expectedGuardRead, payload, encodes: 2, decodes: 1 },
        ]);
        expect(staged).toMatchObject({ sessionIndex: lastIndex, payload });
        const rows = db.select().from(commands).all();
        expect(rows).toHaveLength(1);
        const retained =
          yield* aggregateSessionRepoDbConfig.tables.commands.decodeRow(
            rows[0]!,
          );
        const { completedAt, result } = retained.stagingOutcome;
        expect(retained.sessionIndex).toBe(lastIndex);
        expect(JSON.parse(retained.payload)).toMatchObject({
          label: 'untitled',
        });
        expect(events).toEqual(['tables', 'journal']);
        expect(onCommandStaged).toHaveBeenCalledExactlyOnceWith({
          ...expectedOriginal,
          ...aggregate,
          claims: admitted.claims,
          payload: retained.payload,
          stagingOutcome: { result, completedAt: completedAt.toISOString() },
        });
        const inverses = retained.inverseOperations ?? [];
        const [moved, deleted] = inverses;
        if (
          moved?.operationName !== 'move' ||
          deleted?.operationName !== 'delete'
        ) {
          throw new Error('Expected move and delete');
        }
        expect(inverses).toMatchObject([
          { ...entryIdentity, previousUpdatedAt: updatedAt },
          entryIdentity,
        ]);
        const codecs = operationCodecs(entryV1);
        expect(
          yield* Schema.decodeUnknownEffect(codecs.moveInverse)(
            moved.inverseOperation,
          ),
        ).toEqual({ property: 'folderId', prevId: oldFolder.id });
        expect(
          yield* Schema.decodeUnknownEffect(codecs.deleteInverse)(
            deleted.inverseOperation,
          ),
        ).toEqual({
          resource: { ...movedEntry, updatedAt: completedAt },
        });
        expect(completedAt).not.toEqual(updatedAt);
        expect(read(db)).toEqual({
          ...before,
          entries: [],
          commands: rows,
          metadata: [{ ...aggregateMetadata, lastSessionIndex: lastIndex }],
        });
        expect(db.values(sql`PRAGMA foreign_key_check`)).toEqual([]);
      }),
  );
});

describe('Aggregate Actor Session staging', () => {
  const { commands, sessionMetadata } = aggregateSessionRepoDbConfig.schema;
  const open = Effect.gen(function* () {
    const edit = makeContract({
      definition: defineAggregateContract('edit'),
      version: 1,
      payload: {
        id: primitives.id({ abbreviation: 'ent' }),
        note: primitives.text({ nullable: true }),
      },
      operations: {
        update: entryV1.operations.update,
        remove: entryV1.operations.delete,
      },
      program: ({ payload, operations }) =>
        payload.note === null
          ? operations.remove({ resourceId: payload.id })
          : operations.update({
              resourceId: payload.id,
              attributes: { note: payload.note },
            }),
    });
    const reads = {
      where: { folder: { label: 'Old' } },
      orderBy: { note: 'desc' },
      limit: 1,
      with: { folder: true },
    } as const;
    const guarded: unknown[] = [];
    const markNext = makeContract({
      definition: defineAggregateContract('markNext'),
      version: 1,
      payload: {},
      result: Schema.Array(Schema.String),
      models: {
        folder: { model: folderV1, fields: ['label'] },
        entry: { model: entryV1, fields: ['folderId', 'note'] },
      },
      operations: { mark: entryV1.operations.update },
      guard: Effect.fn(function* ({ db }) {
        guarded.push(...(yield* db.findMany(entryV1, reads)));
      }),
      program: Effect.fn(function* ({ db, operations }) {
        const [entry] = yield* db.findMany(entryV1, reads);
        if (!entry) return [];
        yield* operations.mark({
          resourceId: entry.id,
          attributes: { note: 'marked' },
        });
        return Object.keys(entry).sort();
      }),
    });
    const transfer = makeContract({
      definition: defineAggregateContract('transfer'),
      version: 1,
      payload: { destination: primitives.id({ abbreviation: 'fld' }) },
    });
    const transferExtension = makeAggregateContractExtension(transfer, {
      models: { entry: { model: entryV1, fields: ['folderId'] } },
      operations: { move: entryV1.operations.move },
      program: Effect.fn(function* ({ db, operations, payload }) {
        const entry = yield* db.findFirstOrThrow(entryV1, {
          where: { id: originalEntry.id },
        });
        yield* operations.move({
          resourceId: entry.id,
          property: 'folderId',
          prevId: entry.folderId,
          nextId: payload.destination,
        });
      }),
    });
    const identity = makeIdentity({ userId: primitives.text() });
    const dbVersion = makeQueryDbVersion({ models });
    const actor = makeActor({
      definition: defineAggregateActor({ name: 'member' }),
      version: 1,
      authentication: {
        identity,
        credentialsSchema: Schema.String,
        authenticate: ({ credentials }) =>
          Effect.succeed({ identity: { userId: credentials }, claims: {} }),
      },
      db: dbVersion,
      exposedModels: models,
      session: {},
      contracts: { edit, markNext, transfer },
      selections: {
        folder: dbVersion.findMany(folderV1),
        entry: dbVersion.findMany(entryV1, {
          where: { note: { ne: 'private' } },
        }),
      },
    });
    const staging = makeAggregate({
      definition: defineAggregate({ name: 'staging' }),
      version: 1,
      models,
      actors: { member: actor },
      extensions: { transfer: transferExtension },
    });
    const system = makeSystem({
      name: 'staging',
      aggregates: { staging: { releases: { 1: staging } } },
      services: {},
    });
    const sessionDefinition = makeAggregateSessionDefinition<typeof system>()({
      ...entriesSession,
      identity,
      contracts: actor.contracts,
    });
    const db = yield* openReplica(models, aggregateSessionRepoDbConfig.tables);
    for (const folder of [oldFolder, newFolder]) {
      db.insert(folderV1.drizzleSchema)
        .values(yield* folderV1.table.encodeRow(folder))
        .run();
    }
    // The selected snapshot includes both folders and omits private entries.
    for (const entry of [
      { ...originalEntry, id: 'ent_first' as const, note: 'b' },
      { ...originalEntry, note: 'a' },
      {
        ...originalEntry,
        id: 'ent_other' as const,
        folderId: newFolder.id,
        note: 'zz-other',
      },
    ]) {
      db.insert(entryV1.drizzleSchema)
        .values(yield* entryV1.table.encodeRow(entry))
        .run();
    }
    db.insert(sessionMetadata).values(aggregateMetadata).run();
    const initialized = yield* makeInitializedAggregateSession({
      db,
      sessionDefinition,
      admitted,
    });
    return { db, initialized, edit, markNext, guarded, transfer };
  });

  it.effect(
    'reads the pending edit within projected, ordered relation results',
    () =>
      Effect.gen(function* () {
        const { db, initialized, edit, markNext, guarded } = yield* open;
        yield* stageAggregateSessionCommandTx(db, {
          initialized,
          contractName: 'edit',
          contract: edit,
          payload: { id: originalEntry.id, note: 'z-pending' },
        }).pipe(withCuidFactory);
        const staged = yield* stageAggregateSessionCommandTx(db, {
          initialized,
          contractName: 'markNext',
          contract: markNext,
          payload: {},
        }).pipe(withCuidFactory);
        expect(guarded).toEqual([
          {
            id: originalEntry.id,
            note: 'z-pending',
            folderId: oldFolder.id,
            folder: { id: oldFolder.id, label: 'Old' },
          },
        ]);
        expect(staged.stagingOutcome.result).toEqual([
          'folder',
          'folderId',
          'id',
          'note',
        ]);
        expect(
          readGraph(db).entries.sort((a, b) => a.id.localeCompare(b.id)),
        ).toMatchObject([
          { id: 'ent_first', note: 'b' },
          { id: 'ent_one', note: 'marked' },
          { id: 'ent_other', note: 'zz-other' },
        ]);
      }),
  );

  it.effect.each([
    { operation: 'update', note: 'edited' },
    { operation: 'delete', note: null },
  ])('refuses a missing replica row on explicit $operation', ({ note }) =>
    Effect.gen(function* () {
      const { db, initialized, edit } = yield* open;
      const before = readGraph(db);
      const refused = yield* stageAggregateSessionCommandTx(db, {
        initialized,
        contractName: 'edit',
        contract: edit,
        payload: { id: 'ent_missing', note },
      }).pipe(withCuidFactory, Effect.exit);
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'operation-row-not-found' },
      });
      expect(readGraph(db)).toEqual(before);
      expect(db.select().from(commands).all()).toEqual([]);
      expect(db.select().from(sessionMetadata).get()).toEqual(
        aggregateMetadata,
      );
    }),
  );

  it.effect(
    'stages an extension-only transfer without changing the replica',
    () =>
      Effect.gen(function* () {
        const { db, initialized, transfer } = yield* open;
        const before = readGraph(db);
        const staged = yield* stageAggregateSessionCommandTx(db, {
          initialized,
          contractName: 'transfer',
          contract: transfer,
          payload: { destination: newFolder.id },
        }).pipe(withCuidFactory);
        expect(staged).toMatchObject({
          sessionIndex: 1,
          commandName: 'transfer',
        });
        expect(readGraph(db)).toEqual(before);
        const retained = db.select().from(commands).all();
        expect(retained).toHaveLength(1);
        expect(
          yield* aggregateSessionRepoDbConfig.tables.commands.decodeRow(
            retained[0],
          ),
        ).toMatchObject({
          sessionIndex: 1,
          commandName: 'transfer',
          inverseOperations: [],
        });
      }),
  );
});

describe('Service Session staging', () => {
  const { commands, serviceSessionMetadata } =
    serviceSessionRepoDbConfig.schema;
  const claims = { identity: { userId: 'one' }, identityBindings: {} };
  const service = {
    ...member,
    systemName: 'staging',
    serviceName: 'staging',
    serviceVersion: 1,
  } as const;

  const initial = {
    _tag: 'Snapshot',
    generation: 0,
    identity: {
      apiUrl: 'https://staging.example',
      publishableKey: 'pub_staging',
      ...service,
      claims,
      definitionHash: 'staging',
    },
    state: {
      localAvailability: 'available',
      authentication: 'remembered',
      synchronization: 'offline',
      blockedWork: false,
      admissionRejection: null,
      failure: null,
    },
    metadata: {
      nodeId: 'node_staging',
      sessionKey: 'staging',
      admittedThroughPushIndex: 0,
      pushPaused: false,
      serviceIndex: 0,
      dispositionChainHash: genesisHash,
    },
    nodeIndex: 0,
    pushIndex: 0,
    outcomeIndex: 0,
    commandCoverage: [],
    resources: [
      oldFolder,
      newFolder,
      {
        ...originalEntry,
        details: JSON.stringify(originalEntry.details),
        modelName: 'entry',
        version: 1,
      },
    ],
  } as const;
  const deletion = {
    ...initial,
    _tag: 'Delta',
    afterNodeIndex: 0,
    nodeIndex: 1,
    metadata: {
      ...initial.metadata,
      serviceIndex: 1,
      dispositionChainHash: '1'.repeat(64),
    },
    delta: {
      upserted: [],
      deleted: [{ modelName: 'folder', id: 'fld_new' }],
    },
  } as const;

  const open = Effect.gen(function* () {
    const db = yield* openReplica(models, serviceSessionRepoDbConfig.tables);
    const observations: unknown[] = [];
    const contract = makeContract({
      definition: defineServiceContract('moveThenDelete'),
      ...moveThenDelete,
      payload: { label },
      guard: Effect.fn(function* ({ db, payload }) {
        observations.push({
          payload,
          entry: yield* db.findFirst(entryV1),
          folder: yield* db.findFirst(folderV1, {
            where: { id: oldFolder.id },
          }),
        });
      }),
      program: Effect.fn(function* ({ db, operations }) {
        const destination = yield* db.findFirst(folderV1, {
          where: { id: newFolder.id },
        });
        if (!destination) return;
        yield* operations.move(move);
        yield* operations.remove({ resourceId: originalEntry.id });
      }),
    });
    const definition = makeServiceSessionDefinition({
      identity: makeIdentity({ userId: primitives.text() }),
      ...service,
      models,
      contracts: { moveThenDelete: contract },
    });
    return { db, definition, observations, contract };
  });
  const read = (db: ISqliteDrizzleDb) => ({
    ...readGraph(db),
    commands: db.select().from(commands).all(),
    metadata: db.select().from(serviceSessionMetadata).all(),
  });

  for (const [reason, positions, code, providedClaims = claims] of [
    ...invalidPositions,
    ['duplicate metadata', [0, 0], 'session-metadata-ambiguous'],
    ['invalid claims', [0], 'service-session-claims-invalid', {}],
  ] as const) {
    it.effect(`prevents staging on ${reason}`, () =>
      Effect.gen(function* () {
        const { db, definition, observations, contract } = yield* open;
        for (const lastSessionIndex of positions) {
          db.insert(serviceSessionMetadata)
            .values({ ...progress, lastSessionIndex, serviceIndex: 0 })
            .run();
        }
        const before = read(db);
        const onCommandStaged = vi.fn();
        const refused = yield* stageServiceSessionCommandTx({
          db,
          definition,
          sessionId,
          contract,
          payload: {},
          claims: providedClaims,
          onCommandStaged,
        }).pipe(withCuidFactory, Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
        expect(observations).toEqual([]);
        expect(onCommandStaged).not.toHaveBeenCalled();
        expect(read(db)).toEqual(before);
      }),
    );
  }
  it.effect(
    'installs the winning label and keeps a conflicting rename pending',
    () =>
      Effect.gen(function* () {
        const rename = makeContract({
          definition: defineServiceContract('rename'),
          version: 1,
          payload: { label: primitives.text() },
          operations: { rename: folderV1.operations.update },
          program: ({ payload, operations }) =>
            operations.rename({
              resourceId: oldFolder.id,
              attributes: payload,
            }),
        });
        const definition = makeServiceSessionDefinition({
          identity: makeIdentity({ userId: primitives.text() }),
          ...service,
          models,
          contracts: { rename },
        });
        const db = yield* openReplica(
          models,
          serviceSessionRepoDbConfig.tables,
        );
        const replica = { db, definition, sessionId } as const;
        const installed = yield* installServiceNodeView({
          ...replica,
          delivery: initial,
        });
        yield* stageServiceSessionCommandTx({
          ...replica,
          contract: rename,
          claims,
          payload: { label: 'Claimed' },
        }).pipe(withCuidFactory);
        const original = db.select().from(commands).get();
        expect(original?.inverseOperations).toEqual(expect.any(String));

        yield* installServiceNodeView({
          ...replica,
          installed,
          delivery: {
            ...deletion,
            delta: {
              upserted: [{ ...newFolder, label: 'Claimed' }],
              deleted: [],
            },
          },
        });
        expect(readGraph(db).folders).toMatchObject([
          { id: oldFolder.id, label: 'Old' },
          { id: newFolder.id, label: 'Claimed' },
        ]);
        expect(db.select().from(commands).all()).toEqual([
          { ...original, inverseOperations: null },
        ]);
      }),
  );

  // 1. Move an entry. 2. Hide its destination. 3. Restore it and replay the authored deletion.
  it.effect(
    'keeps a Service move visible when the destination leaves the selection',
    () =>
      Effect.gen(function* () {
        // 1 — The command uses the original destination even when it later disappears.
        const relocate = makeContract({
          definition: defineServiceContract('relocate'),
          version: 1,
          payload: {},
          models: { folder: { model: folderV1, fields: ['label'] } },
          operations: {
            move: entryV1.operations.move,
            remove: folderV1.operations.delete,
          },
          program: Effect.fn(function* ({ db, operations }) {
            const destination = yield* db.findFirst(folderV1, {
              where: { id: 'fld_new' },
            });
            if (destination?.label === 'Consolidated') {
              yield* operations.remove({ resourceId: 'fld_old' });
            }
            yield* operations.move(move);
          }),
        });
        const definition = makeServiceSessionDefinition({
          identity: makeIdentity({ userId: primitives.text() }),
          ...service,
          models,
          contracts: { relocate },
        });
        const db = yield* openReplica(
          models,
          serviceSessionRepoDbConfig.tables,
        );
        const replica = { db, definition, sessionId } as const;
        const installed = yield* installServiceNodeView({
          ...replica,
          delivery: initial,
        });
        yield* stageServiceSessionCommandTx({
          ...replica,
          contract: relocate,
          claims,
          payload: {},
        }).pipe(withCuidFactory);
        const original = db.select().from(commands).get();
        expect(readGraph(db).entries).toMatchObject([
          { folderId: newFolder.id },
        ]);
        // 2 — The visible ID survives even when the destination leaves the selection.
        const filtered = yield* installServiceNodeView({
          ...replica,
          installed,
          delivery: deletion,
        });
        if (filtered === 'gap') throw new Error('Expected deletion');
        expect(db.select().from(commands).all()).toEqual([original]);
        expect(readGraph(db)).toMatchObject({
          entries: [{ folderId: newFolder.id }],
          folders: [{ id: oldFolder.id }],
        });
        // 3 — Seeing the consolidated destination now triggers the authored deletion.
        const restored = {
          ...deletion,
          afterNodeIndex: 1,
          nodeIndex: 2,
          metadata: {
            ...initial.metadata,
            serviceIndex: 2,
            dispositionChainHash: '2'.repeat(64),
          },
          delta: {
            upserted: [{ ...newFolder, label: 'Consolidated' }],
            deleted: [],
          },
        };
        const active = yield* installServiceNodeView({
          ...replica,
          installed: filtered,
          delivery: restored,
        });
        if (active === 'gap') throw new Error('Expected reactivation');
        expect(readGraph(db)).toMatchObject({
          entries: [{ folderId: newFolder.id }],
          folders: [{ id: newFolder.id }],
        });
        expect(db.select().from(commands).get()?.inverseOperations).toBeTypeOf(
          'string',
        );
        db.$client.sqlite3.exec(
          db.$client.db,
          `
          CREATE TEMP TRIGGER keep_destination BEFORE DELETE ON folder
          WHEN OLD.id = 'fld_new' BEGIN SELECT RAISE(ABORT, 'Unexpected parent removal'); END;
        `,
        );
        const replayed = yield* installServiceNodeView({
          ...replica,
          installed: active,
          delivery: {
            ...restored,
            afterNodeIndex: 2,
            nodeIndex: 3,
            metadata: {
              ...initial.metadata,
              serviceIndex: 3,
              dispositionChainHash: '3'.repeat(64),
            },
            delta: {
              upserted: [
                oldFolder,
                {
                  ...restored.delta.upserted[0]!,
                  updatedAt: new Date(updatedAt.getTime() + 1000),
                },
              ],
              deleted: [],
            },
          },
        });
        expect(replayed).toMatchObject({ afterNodeIndex: 3 });
        expect(readGraph(db)).toMatchObject({
          entries: [{ folderId: newFolder.id }],
          folders: [{ id: newFolder.id }],
        });
      }),
  );

  const invalidInverse = 'invalid-inverse-operation';
  const required = 'operation-inverse-required';
  for (const [field, index, changed, code] of [
    ['model name', 1, { modelName: 'missing' }, 'node-resource-model-invalid'],
    [
      'model version',
      1,
      { modelVersion: 2 },
      'unknown-applied-operation-model-version',
    ],
    ['resource prefix', 1, { resourceId: 'fld_old' }, invalidInverse],
    ['deleted row ID', 1, { resourceId: 'ent_other' }, invalidInverse],
    ['delete body', 1, { inverseOperation: 'null' }, required],
    ['move body', 0, { inverseOperation: 'null' }, required],
    [
      'move property',
      0,
      { inverseOperation: '{"property":"note","prevId":"fld_old"}' },
      invalidInverse,
    ],
  ] as const) {
    it.effect(
      `refuses a corrupt inverse ${field} without installing the delta`,
      () =>
        Effect.gen(function* () {
          const { db, definition, contract } = yield* open;
          const replica = { db, definition, sessionId } as const;
          const installed = yield* installServiceNodeView({
            ...replica,
            delivery: initial,
          });
          yield* stageServiceSessionCommandTx({
            ...replica,
            contract,
            claims,
            payload: {},
          }).pipe(withCuidFactory);
          const row = db.select().from(commands).get()!;
          const retained =
            yield* serviceSessionRepoDbConfig.tables.commands.decodeRow(row);
          const inverses = retained.inverseOperations!.map((operation, i) =>
            i === index ? { ...operation, ...changed } : operation,
          );
          db.update(commands)
            .set({ inverseOperations: JSON.stringify(inverses) })
            .run();
          const before = read(db);
          const publish = vi.fn();
          const stop = db.$client.subscribeToTableChanges(publish);
          const refused = yield* installServiceNodeView({
            ...replica,
            installed,
            delivery: deletion,
          }).pipe(Effect.exit);
          stop();
          expect(Exit.findErrorOption(refused)).toMatchObject({
            value: { code },
          });
          expect(read(db)).toEqual(before);
          expect(publish).not.toHaveBeenCalled();
        }),
    );
  }

  it.effect(
    'commits the last position, restores both inverses and transfers a successful no-op',
    () =>
      Effect.gen(function* () {
        const { db, definition, observations, contract } = yield* open;
        const replica = { db, definition, sessionId } as const;
        const installed = yield* installServiceNodeView({
          ...replica,
          delivery: initial,
        });
        db.update(serviceSessionMetadata)
          .set({ lastSessionIndex: lastIndex - 1 })
          .run();
        const before = readGraph(db);
        const { events, stop, onCommandStaged } = failJournalAfterCommit(db);
        const staged = yield* stageServiceSessionCommandTx({
          ...replica,
          contract,
          claims,
          payload: {},
          onCommandStaged,
        }).pipe(withCuidFactory);
        stop();
        const guardRead = {
          ...expectedGuardRead,
          payload: { label: 'untitled' },
        };
        expect(observations).toEqual([guardRead]);
        const retainedRows = db.select().from(commands).all();
        expect(retainedRows).toHaveLength(1);
        const retained =
          yield* serviceSessionRepoDbConfig.tables.commands.decodeRow(
            retainedRows[0]!,
          );
        expect(retained.sessionIndex).toBe(lastIndex);
        expect(JSON.parse(retained.payload)).toEqual({});
        const { completedAt, result } = retained.stagingOutcome;
        expect(staged.command).toEqual({
          ...expectedOriginal,
          serviceName: 'staging',
          claims,
          payload: retained.payload,
          stagingOutcome: { result, completedAt: completedAt.toISOString() },
        });
        expect(events).toEqual(['tables', 'journal']);
        expect(onCommandStaged).toHaveBeenCalledExactlyOnceWith(staged.command);
        expect(readGraph(db).entries).toEqual([]);
        expect(retained.inverseOperations).toMatchObject([
          {
            ...entryIdentity,
            operationName: 'move',
            previousUpdatedAt: updatedAt,
          },
          { ...entryIdentity, operationName: 'delete' },
        ]);
        const deleted = retained.inverseOperations![1]!;
        if (deleted.operationName !== 'delete') {
          throw new Error('Expected retained delete');
        }
        expect(
          yield* Schema.decodeUnknownEffect(
            operationCodecs(entryV1).deleteInverse,
          )(deleted.inverseOperation),
        ).toEqual({
          resource: { ...movedEntry, updatedAt: completedAt },
        });
        expect(completedAt).not.toEqual(updatedAt);
        // Removing the destination restores both inverses before replaying a no-op.
        const replayed = yield* installServiceNodeView({
          ...replica,
          installed,
          delivery: deletion,
        });
        if (replayed === 'gap') throw new Error('Expected contiguous deletion');
        expect(observations).toEqual([guardRead, guardRead]);
        expect(readGraph(db)).toEqual({
          ...before,
          folders: before.folders.filter(row => row.id !== newFolder.id),
        });
        expect(db.select().from(commands).get()).toEqual({
          ...retainedRows[0],
          inverseOperations: '[]',
        });
        yield* installServiceNodeView({
          ...replica,
          installed: replayed,
          delivery: {
            ...deletion,
            afterNodeIndex: 1,
            nodeIndex: 2,
            pushIndex: 1,
            delta: { upserted: [], deleted: [] },
            commandCoverage: [
              {
                sessionId: 'sesn_entries',
                sessionIndex: lastIndex,
                commandName: 'moveThenDelete',
                nodeId: 'node_staging',
                nodeIndex: 2,
                pushIndex: 1,
                resolution: null,
              },
            ],
          },
        });
        expect(db.select().from(commands).get()).toEqual({
          ...retainedRows[0],
          nodeId: 'node_staging',
          nodeIndex: 2,
          pushIndex: 1,
          inverseOperations: null,
        });
        expect(observations).toHaveLength(2);
        expect(db.select().from(serviceSessionMetadata).get()).toEqual({
          lastSessionIndex: lastIndex,
          afterNodeIndex: 2,
          serviceIndex: 1,
          dispositionChainHash: '1'.repeat(64),
        });
        expect(db.values(sql`PRAGMA foreign_key_check`)).toEqual([]);
      }),
  );
});

describe('Session lifetime ownership', () => {
  function lifetimeFixture(onDispose: () => void = () => {}) {
    return makeSessionLifetime({
      runtime: ManagedRuntime.make(Layer.empty),
      reportFailure: vi.fn(),
      getFailure: () => null,
      onDispose,
    });
  }
  it('joins canceled work before cleanup and fences reentrant disposal', async () => {
    const events: string[] = [];
    const resourceClosing = Promise.withResolvers<void>();
    const releaseResource = Promise.withResolvers<void>();
    const workStarted = Promise.withResolvers<void>();
    const onDispose = vi.fn<() => void>();
    const lifetime = lifetimeFixture(onDispose);
    onDispose.mockImplementation(() => {
      events.push('revoke');
      expect(lifetime.dispose()).toBe(lifetime.closed);
    });
    await lifetime.initialize(() =>
      Effect.addFinalizer(() =>
        Effect.promise(async () => {
          events.push('resource-start');
          resourceClosing.resolve();
          await releaseResource.promise;
          events.push('resource-end');
        }),
      ),
    );
    expect(() => lifetime.initialize(() => Effect.void)).toThrow(
      expect.objectContaining({ code: 'session-already-mounted' }),
    );
    const work = lifetime.runPromise(
      Effect.gen(function* () {
        workStarted.resolve();
        yield* Effect.never;
      }).pipe(
        Effect.onExit(() =>
          Effect.sync(() => {
            expect(lifetime.signal.aborted).toBe(true);
            events.push('work');
          }),
        ),
      ),
    );
    void work.catch(() => undefined);
    await workStarted.promise;
    const disposal = lifetime.dispose();
    expect(lifetime.signal.aborted).toBe(true);
    expect(lifetime.dispose()).toBe(disposal);
    expect(onDispose).toHaveBeenCalledTimes(1);
    expect(() => lifetime.runSync(Effect.void)).toThrow(
      expect.objectContaining({ code: 'session-initialization-canceled' }),
    );
    await resourceClosing.promise;
    expect(events.slice(0, 2)).toEqual(
      expect.arrayContaining(['revoke', 'work']),
    );
    expect(events.slice(2)).toEqual(['resource-start']);
    releaseResource.resolve();
    await disposal;
    expect(events.slice(2)).toEqual(['resource-start', 'resource-end']);
  });

  it('joins asynchronous finalizers from suspended runSync', async () => {
    const events: string[] = [];
    const finalizing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const lifetime = lifetimeFixture();
    await lifetime.initialize(() =>
      Effect.addFinalizer(() => Effect.sync(() => events.push('resource'))),
    );
    expect(() =>
      lifetime.runSync(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(() =>
            Effect.promise(async () => {
              finalizing.resolve();
              await release.promise;
              events.push('execution');
            }),
          );
          yield* Effect.never;
        }).pipe(Effect.scoped),
      ),
    ).toThrow(expect.toSatisfy(Cause.isAsyncFiberError));
    await finalizing.promise;
    const disposal = lifetime.dispose();
    expect(events).toEqual([]);
    release.resolve();
    await disposal;
    expect(events).toEqual(['execution', 'resource']);
  });
  const idleStore = () =>
    createStore<ISessionLifecycleState>(() => ({
      status: 'idle',
      failure: null,
    }));
  it('reports cleanup failure separately from startup failure', async () => {
    const startupFailure = makeZerospinError('node-authentication-rejected');
    const cleanupFailure = new Error('resource cleanup failed');
    const store = idleStore();
    const reportFailure = makeSessionFailureReporter({
      store,
      onTerminalFailure: () => lifetime.retire(),
    });
    const lifetime = makeSessionLifetime({
      runtime: ManagedRuntime.make(Layer.empty),
      reportFailure,
      getFailure: () => store.getState().failure,
      onDispose: () => {},
    });
    const initialization = lifetime.initialize(() =>
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.die(cleanupFailure));
        return yield* startupFailure;
      }),
    );
    await expect(initialization).rejects.toMatchObject({
      code: startupFailure.code,
    });
    await expect(lifetime.dispose()).rejects.toBe(cleanupFailure);
    expect(store.getState().failure?.code).toBe(startupFailure.code);
  });
  function lifecycleFixture() {
    const store = idleStore();
    const lifecycle = makeSessionLifecycle({
      layer: undefined,
      infrastructure: Layer.empty,
      store,
      telemetryCollector: makeTelemetryCollector(),
      reportFailure: vi.fn(),
      onDispose: () => {},
    });
    return { store, lifecycle };
  }

  it('cancels a queued replacement', async () => {
    const { lifecycle } = lifecycleFixture();
    const cleaning = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await lifecycle.initialize(() =>
      Effect.addFinalizer(() =>
        Effect.promise(async () => {
          cleaning.resolve();
          await release.promise;
        }),
      ),
    );
    const closing = lifecycle.dispose();
    const replacementStarted = vi.fn();
    const replacement = lifecycle.initialize(() =>
      Effect.sync(replacementStarted),
    );
    void replacement.catch(() => undefined);
    await cleaning.promise;
    expect(replacementStarted).not.toHaveBeenCalled();
    expect(lifecycle.dispose()).toBe(closing);
    await expect(replacement).rejects.toMatchObject({
      code: 'session-initialization-canceled',
    });
    release.resolve();
    await closing;
  });

  it('refuses replacement after failed cleanup', async () => {
    const { lifecycle } = lifecycleFixture();
    const replacementStarted = vi.fn();
    const cleanupFailure = new Error('cannot release resource');
    await lifecycle.initialize(() =>
      Effect.addFinalizer(() => Effect.die(cleanupFailure)),
    );
    const failedClosing = lifecycle.dispose();
    const refusedReplacement = lifecycle.initialize(() =>
      Effect.sync(replacementStarted),
    );
    await expect(failedClosing).rejects.toBe(cleanupFailure);
    await expect(refusedReplacement).rejects.toBe(cleanupFailure);
    expect(replacementStarted).not.toHaveBeenCalled();
  });

  it('keeps disposed status when bootstrap cancels its lifetime', async () => {
    const { store, lifecycle } = lifecycleFixture();
    lifecycle.runSync(Effect.void);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const initializing = lifecycle.initialize(() =>
        Effect.sync(() => {
          void lifecycle.dispose();
        }),
      );
      await expect(initializing).rejects.toMatchObject({
        code: 'session-initialization-canceled',
      });
      expect(store.getState().status).toBe('disposed');
      await lifecycle.dispose();
    }
  });
  it('rejects extra identity fields before acquiring a replica', () => {
    const identity = { userId: 'alice', instanceId: 'gam_other' };
    expect(() =>
      makeMockAggregateSession({
        aggregateId: 'test',
        identity,
        definition: gameSessionDefinition,
      }),
    ).toThrow(/Expected no excess property.*instanceId/s);
  });

  it.each([
    {
      name: 'Aggregate',
      open: () =>
        makeMockAggregateSession({
          definition: readOnlyEntries,
          aggregateId: 'entries-lifetime',
          identity: { userId: 'user_lifetime' },
        }),
    },
    {
      name: 'Service',
      open: () =>
        makeMockServiceSession({
          definition: catalogSessionDefinition,
          identity: { userId: 'user_lifetime' },
        }),
    },
  ])(
    'reinitializes a Mock $name replica after complete disposal',
    async ({ open }) => {
      allowOnlyLocalSqliteWasm();
      const session = open();
      try {
        await session.initialize();
        const before = session.store.getState().initialized;
        expect(before?.claims.identity).toEqual({ userId: 'user_lifetime' });
        const disposed = session.dispose();
        expect(session.store.getState().initialized).toBeNull();
        await disposed;
        await session.initialize();
        expect(session.store.getState().initialized).not.toBeNull();
        expect(session.store.getState().initialized).not.toBe(before);
      } finally {
        await session.dispose();
      }
    },
  );
});

class StagingGreeting extends Context.Service<StagingGreeting, string>()(
  'StagingGreeting',
) {}

const greetingInbox = defineService({ name: 'greeting-inbox' });
const receiveGreeting = makeContract({
  definition: defineServiceContract('receiveGreeting'),
  version: 1,
  payload: { body: primitives.text() },
  operations: { create: messageV1.operations.create },
  program: ({ payload, operations }) =>
    operations.create({
      resourceId: 'msg_greeting',
      attributes: { author: 'guest', body: payload.body },
    }),
});
const sendGreeting = makeContract({
  definition: defineAggregateContract('sendGreeting'),
  version: 1,
  payload: {},
  result: Schema.String,
  operations: {
    send: makeCommandOperation({
      destination: { service: greetingInbox, version: 1 },
      contract: receiveGreeting,
    }),
  },
  program: ({ operations }) =>
    Effect.gen(function* () {
      const body = yield* StagingGreeting;
      yield* operations.send({ payload: { body } });
      return body;
    }),
});
const greetingSessionDefinition = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ userId: primitives.text() }),
  systemName: 'test',
  aggregateName: 'user',
  aggregateVersion: 1,
  actorName: 'user',
  actorVersion: 1,
  sessionName: 'user',
  models: {},
  contracts: { sendGreeting },
});

describe('Aggregate contract-only command session', () => {
  function greetingSession() {
    const actual = makeMockAggregateSession({
      definition: greetingSessionDefinition,
      aggregateId: 'user_one',
      identity: { userId: 'user_one' },
      layer: Layer.succeed(StagingGreeting, 'hello'),
    });
    const session: IAggregateCommandSession<{
      sendGreeting: typeof sendGreeting;
    }> = actual;
    return { actual, session };
  }
  const greeting = { contractName: 'sendGreeting', payload: {} } as const;
  it('refuses staging before initialization', () => {
    const { actual, session } = greetingSession();
    const result = stageAggregateSessionCommand({ session, ...greeting });
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-session-not-ready' },
    });
    expect(actual.store.getState().failure?.code).toBe(
      'aggregate-session-not-ready',
    );
  });

  it('throws the terminal Session failure on staging', () => {
    const { actual, session } = greetingSession();
    const failure = makeZerospinError('node-authentication-rejected');
    actual.store.setState({ status: 'failed', failure });
    expect(() =>
      stageAggregateSessionCommand({ session, ...greeting }),
    ).toThrow(failure);
  });

  it('runs a contract with its custom Effect service', async () => {
    allowOnlyLocalSqliteWasm();
    const { actual, session } = greetingSession();
    try {
      await actual.initialize();
      const result = stageAggregateSessionCommand({ session, ...greeting });
      expect(result).toMatchObject({
        _tag: 'Success',
        success: { stagingOutcome: { result: 'hello' } },
      });
    } finally {
      await actual.dispose();
    }
  });
});

describe('Fresh harness commands', () => {
  it.effect('initializes the addressed release Layer once', () =>
    Effect.gen(function* () {
      let acquisitions = 0;
      const service = defineService({ name: 'greeting' });
      const greet = makeContract({
        definition: defineServiceContract('greet'),
        version: 1,
        payload: { id: primitives.id({ abbreviation: 'msg' }) },
        result: Schema.String,
        operations: { create: messageV1.operations.create },
        program: ({ payload, operations }) =>
          Effect.gen(function* () {
            const body = yield* StagingGreeting;
            yield* operations.create({
              resourceId: payload.id,
              attributes: { author: 'guest', body },
            });
            return body;
          }),
      });
      const first = makeService({
        definition: service,
        version: 1,
        models: { message: messageV1 },
        contracts: { greet },
        actors: {},
        layer: Layer.effect(
          StagingGreeting,
          Effect.promise(async () => {
            acquisitions++;
            return 'first';
          }),
        ),
      });
      const second = upgradeService({
        version: 2,
        rebuildFrom: first,
        models: { message: messageV1 },
        layer: Layer.succeed(StagingGreeting, 'second'),
      });
      const harness = yield* makeSystemHarness({
        system: makeSystem({
          name: 'greetings',
          aggregates: {},
          services: {
            greeting: { releases: { 1: first, 2: second } },
          },
        }),
      });
      expect(acquisitions).toBe(0);
      const input = {
        kind: 'system',
        origin: 'system',
        serviceName: 'greeting',
        commandName: 'greet',
        contractVersion: 1,
      } as const;
      for (const [id, serviceVersion, expected] of [
        ['cmd_greeting_first', 1, 'first'],
        ['cmd_greeting_second', 2, 'second'],
        ['cmd_greeting_first_again', 1, 'first'],
      ] as const) {
        expect(
          yield* harness.push({
            ...input,
            id,
            serviceVersion,
            payload: { id: `msg_${id}` },
          }),
        ).toBe(expected);
      }
      expect(acquisitions).toBe(1);
    }).pipe(withCuidFactory),
  );

  function commandsFixture() {
    const observed: unknown[] = [];
    const { codec, calls } = observeCodec();
    const payload = {
      label,
      weight: primitives.integer({ defaultValue: 1 }),
      details: primitives.json({
        schema: Schema.Struct({
          count: Schema.Number.check(Schema.isGreaterThan(0)),
        }),
      }),
      token: primitives.json({ schema: codec }),
    };
    const aggregateCommand = makeContract({
      definition: defineAggregateContract('create'),
      version: 1,
      payload,
      operations: { create: folderV1.operations.create },
      guard: Effect.fn(function* ({ payload }) {
        observed.push([payload, { ...calls }]);
      }),
      program: Effect.fn(function* ({ payload, operations }) {
        observed.push([payload]);
        yield* operations.create({
          resourceId: 'fld_created',
          attributes: { label: payload.label },
        });
      }),
    });
    const extension = makeAggregateContractExtension(aggregateCommand, {
      models: {},
      operations: { create: messageV1.operations.create },
      program: Effect.fn(function* ({ commandId, payload, operations }) {
        observed.push([commandId, payload]);
        yield* operations.create({
          resourceId: `msg_${commandId}`,
          attributes: { author: 'staging', body: payload.label },
        });
      }),
    });
    const aggregate = makeAggregate({
      definition: defineAggregate({ name: 'staging' }),
      version: 1,
      models: { folder: folderV1, message: messageV1 },
      contracts: { create: aggregateCommand },
      actors: {},

      extensions: { create: extension },
    });
    const serviceCommand = makeContract({
      definition: defineServiceContract('create'),
      version: 1,
      payload,
      operations: { create: folderV1.operations.create },
      guard: Effect.fn(function* ({ payload }) {
        observed.push([payload]);
      }),
      program: Effect.fn(function* ({ payload, operations }) {
        observed.push([payload]);
        yield* operations.create({
          resourceId: 'fld_created',
          attributes: { label: payload.label },
        });
      }),
    });
    const service = makeService({
      definition: defineService({ name: 'staging-service' }),
      version: 1,
      models: { folder: folderV1 },
      contracts: { create: serviceCommand },
      actors: {},
    });
    const system = makeSystem({
      name: 'staging',
      aggregates: { staging: { releases: { 1: aggregate } } },
      services: {
        'staging-service': { releases: { 1: service } },
      },
    });
    return { aggregateCommand, serviceCommand, system, observed, calls };
  }
  const payload = { details: { count: 1 }, token: 'value!' };
  const decoded = { ...payload, label: 'untitled', weight: 1 };
  const base = {
    commandName: 'create',
    contractVersion: 1,
    kind: 'system',
    origin: 'system',
    payload,
  } as const;
  const origin = { ...base, ...aggregate };
  const destination = {
    ...base,
    serviceName: 'staging-service',
    serviceVersion: 1,
  };

  it.effect(
    'decodes Aggregate defaults and token once before guard, program and extension',
    () =>
      Effect.gen(function* () {
        const { system, observed } = commandsFixture();
        const harness = yield* makeSystemHarness({ system });
        yield* harness.push({ ...origin, id: 'cmd_default_aggregate' });
        expect(observed).toEqual([
          [decoded, { encodes: 1, decodes: 1 }],
          [decoded],
          ['cmd_default_aggregate', decoded],
        ]);
      }).pipe(withCuidFactory),
  );
  it.effect('decodes Service defaults before guard and program', () =>
    Effect.gen(function* () {
      const { system, observed } = commandsFixture();
      const harness = yield* makeSystemHarness({ system });
      yield* harness.push({ ...destination, id: 'cmd_default_service' });
      expect(observed).toEqual([[decoded], [decoded]]);
    }).pipe(withCuidFactory),
  );

  it.effect('preserves a decoded JSON token through server preparation', () =>
    Effect.gen(function* () {
      const { aggregateCommand, calls } = commandsFixture();
      const prepared = yield* prepareAggregateInvocation({
        contract: aggregateCommand,
        command: {
          ...origin,
          payload: decoded,
          id: 'cmd_direct_aggregate',
        },
      });
      expect(prepared.command.payload).toEqual(decoded);
      expect(calls).toEqual({ encodes: 0, decodes: 0 });
    }),
  );

  it.effect.each([
    { field: 'JSON count', changed: { details: { count: 0 } } },
    { field: 'integer weight', changed: { weight: 1.5 } },
  ])('refuses invalid $field before invoking callbacks', ({ changed }) =>
    Effect.gen(function* () {
      const { system, observed } = commandsFixture();
      const harness = yield* makeSystemHarness({ system });
      const refused = yield* harness
        .push({
          ...origin,
          id: 'cmd_invalid',
          payload: { ...payload, ...changed },
        })
        .pipe(Effect.exit);
      expect(Exit.findErrorOption(refused)).toMatchObject({
        value: { code: 'encode-command-payload-failed' },
      });
      expect(observed).toEqual([]);
    }).pipe(withCuidFactory),
  );

  const invalidPayload = { ...decoded, details: { count: 0 } };
  const invalidInvocations = [
    ['name', { commandName: 'other' }, 'contract-command-name-mismatch'],
    ['version', { contractVersion: 2 }, 'contract-payload-version-unsupported'],
    [
      'JSON payload',
      { payload: invalidPayload },
      'encode-command-json-payload-field-failed',
    ],
  ] as const;
  for (const [field, changed, code] of [
    ...invalidInvocations,
    ['empty ID', { aggregateId: '' }, 'contract-aggregate-id-required'],
  ] as const) {
    it.effect(`refuses invalid Aggregate ${field}`, () =>
      Effect.gen(function* () {
        const { aggregateCommand } = commandsFixture();
        const command = {
          ...origin,
          id: 'cmd_direct_aggregate' as const,
          payload: decoded,
          ...changed,
        };
        const refused = yield* prepareAggregateInvocation({
          contract: aggregateCommand,
          command,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
      }),
    );
  }
  for (const [field, changed, code] of [
    ...invalidInvocations,
    [
      'Aggregate ID',
      { aggregateId: 'one' },
      'contract-service-aggregate-id-forbidden',
    ],
  ] as const) {
    it.effect(`refuses invalid Service ${field}`, () =>
      Effect.gen(function* () {
        const { serviceCommand } = commandsFixture();
        const command = {
          ...destination,
          id: 'cmd_direct_service' as const,
          payload: decoded,
          ...changed,
        };
        const refused = yield* prepareServiceInvocation({
          contract: serviceCommand,
          command,
        }).pipe(Effect.exit);
        expect(Exit.findErrorOption(refused)).toMatchObject({
          value: { code },
        });
      }),
    );
  }
});
