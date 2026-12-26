import { RoutePattern } from '@remix-run/route-pattern';
import { makeStandaloneAggregateSession } from '@zerospin/browser/makeStandaloneAggregateSession';
import { makeStagedCommandJournal } from '@zerospin/browser/stagedCommandJournal/makeStagedCommandJournal';
import { standaloneStorageKey } from '@zerospin/browser/StandaloneNode/standaloneIdentity';
import { AggregateNodeCommandSchema } from '@zerospin/core/AggregateNode/AggregateNodeCommandSchema';
import { stageAggregateSessionCommand } from '@zerospin/core/aggregateSession/stageCommand/stageAggregateSessionCommand';
import { defineAggregateContract } from '@zerospin/core/contracts/defineAggregateContract';
import { makeContract } from '@zerospin/core/contracts/make/makeContract';
import { makeAggregateSessionDefinition } from '@zerospin/core/sessionDefinition/makeAggregateSessionDefinition';
import type { ISystem } from '@zerospin/core/system/types';
import { zerospinDevtoolsStore } from '@zerospin/devtools/zerospinDevtoolsStore';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { counter } from './aggregate-host.browser.ts';
import { archiveFileV1 } from './standalone-sync/archiveFileV1.ts';
import { author, createFileV1 } from './standalone-sync/createFileV1.ts';
import { deleteFolderV1 } from './standalone-sync/deleteFolderV1.ts';
import { fileV1 } from './standalone-sync/fileV1.ts';
import { folderV1 } from './standalone-sync/folderV1.ts';

// Both the page and the SharedWorker import this module before opening the Session.
export const backendRequests: string[] = [];
const fetchAsset = globalThis.fetch.bind(globalThis);
globalThis.fetch = async (input, init) => {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    globalThis.location.href,
  );
  // Only the in-memory engine has a separate asset. Opening durable storage
  // must still work when the worker cannot fetch another file.
  const memoryAsset =
    url.origin === globalThis.location.origin &&
    url.pathname.endsWith('/wa-sqlite.wasm');
  if (!memoryAsset && !url.href.startsWith('data:application/wasm;base64,')) {
    backendRequests.push(url.pathname);
    throw new Error('Standalone Session attempted a backend request');
  }
  return fetchAsset(input, init);
};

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
export const fileTable = makeDrizzleSchemaFromTable(fileV1.table);

export const definition = makeAggregateSessionDefinition<ISystem>()({
  identity: author,
  systemName: 'standalone',
  aggregateName: 'draft',
  aggregateVersion: 1,
  actorName: 'guest',
  actorVersion: 1,
  sessionName: 'counter',
  models: { counter, folder: folderV1, file: fileV1 },
  contracts: {
    increment,
    deleteFolder: deleteFolderV1,
    createFile: createFileV1,
    archiveFile: archiveFileV1,
  },
});

// The worker sends this separately from the RPC rejection. Either can arrive first.
export function observeAttachmentFailure(runId: string) {
  const channel = new BroadcastChannel(`standalone-sync-probe:${runId}`);
  const failure = Promise.withResolvers<{
    phase: string;
    generation: string;
  } | null>();
  channel.onmessage = ({ data }) => {
    if (data.id !== undefined || !data.attachmentFailure) return;
    const { phase, generation } = data.attachmentFailure;
    failure.resolve({ phase, generation });
  };
  return {
    async read() {
      // Only wait after rejection. A dead worker cannot send diagnostics.
      const timer = setTimeout(() => failure.resolve(null), 1000);
      try {
        return await failure.promise;
      } finally {
        clearTimeout(timer);
      }
    },
    close: () => channel.close(),
  };
}

/** Use the same run ID for two documents and their replacement owner. */
export async function openCounter(
  runId: string,
  workerUrl: string,
  handle: string,
) {
  if (!/^standalone-sync-[a-z0-9-]+$/.test(runId)) {
    throw new Error('Disposable fixture ID required');
  }
  const session = makeStandaloneAggregateSession({
    definition,
    sharedWorkerUrl: workerUrl,
    aggregateId: runId,
    identity: { handle, folder: 'drafts' },
    backupPath: RoutePattern.parse('/:folder/:aggregateId'),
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
      identityKey: await standaloneStorageKey(definition, `/drafts/${runId}`),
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
        sender: db
          .select({ sender: fileTable.senderUserId })
          .from(fileTable)
          .get()?.sender,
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
