import { RoutePattern } from '@remix-run/route-pattern';
import { makeStandaloneAggregateSession } from '@zerospin/browser/makeStandaloneAggregateSession';
import { makeStagedCommandJournal } from '@zerospin/browser/stagedCommandJournal/makeStagedCommandJournal';
import { standaloneStorageKey } from '@zerospin/browser/StandaloneNode/standaloneIdentity';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeIdentity } from '@zerospin/core/identity/makeIdentity';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { zerospinDevtoolsStore } from '@zerospin/devtools/zerospinDevtoolsStore';
import { makeDrizzleSchemaFromTable, primitives } from '@zerospin/shapes';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { counter } from './aggregate-host.browser.ts';
import { archiveFileV1 } from './standalone-sync/archiveFileV1.ts';
import { createFileV1 } from './standalone-sync/createFileV1.ts';
import { deleteFolderV1 } from './standalone-sync/deleteFolderV1.ts';
import { fileV1 } from './standalone-sync/fileV1.ts';
import { folderV1 } from './standalone-sync/folderV1.ts';

export const contractReads: number[] = [];
export const counterTable = makeDrizzleSchemaFromTable(counter.table);
const increment = makeContract({
  definition: defineAggregateContract('increment'),
  version: 1,
  payload: {},
  result: Schema.Number,
  models: { counter: { model: counter, fields: ['amount'] } },
  operations: { update: counter.operations.update },
  program: Effect.fn('standaloneSyncFixture.increment')(function* ({
    db,
    operations,
  }) {
    let suspended = false;
    queueMicrotask(() => {
      suspended = true;
    });
    const row = yield* db.findFirst(counter, {
      where: { id: { eq: 'cnt_host' } },
    });
    if (suspended) {
      throw new Error('Standalone contract suspended during findFirst');
    }
    if (!row) throw new Error('Missing fixture counter');
    contractReads.push(row.amount);
    yield* operations.update({
      resourceId: row.id,
      attributes: { amount: row.amount + 1 },
    });
    return row.amount + 1;
  }),
});

export const folderTable = folderV1.drizzleSchema;
export const fileTable = fileV1.drizzleSchema;

export const definition = makeAggregateSessionDefinition<ISystem>()({
  identity: makeIdentity({ userId: primitives.text() }),
  systemName: 'standalone',
  aggregateName: 'draft',
  aggregateVersion: 1,
  actorName: 'guest',
  actorVersion: 1,
  sessionName: 'counter',
  claimsSchema: Schema.Struct({ aggregateId: Schema.String }),
  models: { counter, folder: folderV1, file: fileV1 },
  contracts: {
    increment,
    deleteFolder: deleteFolderV1,
    createFile: createFileV1,
    archiveFile: archiveFileV1,
  },
});

/** Use the same run ID for two documents and their replacement owner. */
export async function openCounter(runId: string, workerUrl: string) {
  if (!/^standalone-sync-[a-z0-9-]+$/.test(runId)) {
    throw new Error('Disposable fixture ID required');
  }
  const session = makeStandaloneAggregateSession({
    definition,
    sharedWorkerUrl: workerUrl,
    claims: { aggregateId: runId },
    backupPath: RoutePattern.parse(`/${runId}`),
    resources: {
      folder: [
        {
          modelName: 'folder',
          version: 1,
          id: 'fld_docs',
          createdAt: new Date(0),
          updatedAt: new Date(0),
        },
      ],
      file: [],
      counter: Array.from({ length: 65 }, (_, index) => ({
        modelName: 'counter' as const,
        version: 1 as const,
        id:
          index === 0 ? ('cnt_host' as const) : (`cnt_other${index}` as const),
        amount: index === 0 ? 7 : 0,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      })),
    },
  });
  await session.initialize();
  const failures: string[] = [];
  session.store.subscribe((state, previous) => {
    if (state.failure && state.failure !== previous.failure) {
      failures.push(state.failure.code);
    }
  });
  const controls = () => {
    const entry =
      session.sessionId &&
      zerospinDevtoolsStore
        .getState()
        .aggregateSessionsById.get(session.sessionId);
    if (!entry?.pushNow || !entry.setPushPaused) {
      throw new Error('Standalone session controls unavailable');
    }
    return entry;
  };
  const { pushNow, setPushPaused } = controls();
  const nodeId = session.store.getState().nodeState?.nodeId;
  if (!nodeId) throw new Error('Missing Standalone producer');
  return {
    session,
    initialJournal: makeStagedCommandJournal({
      prefix: 'aggregate',
      identityKey: await standaloneStorageKey(definition, `/${runId}`),
      nodeId,
      decode: Schema.decodeUnknownSync(AggregateNodeCommandSchema),
    }),
    controls,
    pushNow,
    setPushPaused,
    read() {
      const state = session.store.getState();
      const db = state.initialized?.db;
      if (!db) return { status: state.status };
      return {
        failures,
        folders: db.select({ id: folderTable.id }).from(folderTable).all(),
        files: db.select({ id: fileTable.id }).from(fileTable).all(),
        amount: db
          .select()
          .from(counterTable)
          .where(eq(counterTable.id, 'cnt_host'))
          .get()?.amount,
        index: state.aggregateIndex,
        node: state.nodeState,
        status: state.status,
      };
    },
  };
}

export { stageAggregateSessionCommand };
