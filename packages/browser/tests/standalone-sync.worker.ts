import { closeNodeStorageOwner } from '@zerospin/browser/Node/closeNodeStorageOwner';
import { makeNodeNamespaceLease } from '@zerospin/browser/Node/makeNodeNamespaceLease';
import { makeWorkerConnections } from '@zerospin/browser/Node/makeWorkerConnections';
import { openWaSqliteNodeStorage } from '@zerospin/browser/Node/openWaSqliteNodeStorage';
import { parseSharedWorkerName } from '@zerospin/browser/sharedWorkerNames';
import { makeStandaloneWorkerRuntime } from '@zerospin/browser/StandaloneNode/makeStandaloneWorkerRuntime';
import { standaloneStorageKey } from '@zerospin/browser/StandaloneNode/standaloneIdentity';
import { StandaloneSharedWorkerApi } from '@zerospin/browser/StandaloneNode/StandaloneSharedWorkerApi';
import {
  aggregateNodeCommands,
  aggregateNodeMetadata,
} from '@zerospin/core/AggregateNode/aggregateNodeTables';
import { makeInMemorySQLite3 } from '@zerospin/core/drizzle/make/makeInMemorySQLite3/makeInMemorySQLite3';
import { eq, sql } from 'drizzle-orm';

import {
  backendRequests,
  contractReads,
  counterTable,
  definition,
  fileTable,
  folderTable,
} from './standalone-sync.browser.ts';

const runId = new URL(globalThis.location.href).searchParams.get('run');
if (runId === null || !/^standalone-sync-[a-z0-9-]+$/.test(runId)) {
  throw new Error('Disposable fixture ID required');
}
const worker = parseSharedWorkerName(String(Reflect.get(globalThis, 'name')));
if (
  worker.kind !== 'standalone' ||
  worker.sessionKey !==
    (await standaloneStorageKey(definition, `/drafts/${runId}`))
) {
  throw new Error('Standalone fixture namespace mismatch');
}
const namespace = `/zerospin/standalone/${worker.sessionKey}`;
const sqliteWasmUrl = new URL('../dist/sqlite.wasm', import.meta.url).href;

// Real SharedWorker transport and owner lifetime, with counters only on this worker's storage opens.
makeWorkerConnections(() => {
  const lease = makeNodeNamespaceLease(namespace);
  const generation = crypto.randomUUID();
  const steps: string[] = [];
  const trace = (step: string) =>
    steps.push(step + '@' + Math.round(performance.now()));
  const channel = new BroadcastChannel(`standalone-sync-probe:${runId}`);
  let failRefresh = false;
  let refreshFaults = 0;
  let storage: Awaited<ReturnType<typeof openWaSqliteNodeStorage>> | undefined;
  const runtime = makeStandaloneWorkerRuntime({
    sessionKey: worker.sessionKey,
    ownership: lease.ready,
    onAttachmentFailure: (phase, error) => {
      if (phase === 'storage.open') {
        const code =
          error instanceof DOMException
            ? error.name
            : error instanceof Error &&
                'code' in error &&
                typeof error.code === 'number'
              ? error.code
              : error instanceof Error &&
                  'code' in error &&
                  error.code === 'node-storage-runtime-unavailable'
                ? 'wasm-unavailable'
                : error instanceof TypeError
                  ? 'TypeError'
                  : 'unknown';
        const wasm = performance
          .getEntriesByName(sqliteWasmUrl)
          .filter(entry => entry instanceof PerformanceResourceTiming)
          .map(entry =>
            [
              entry.responseStatus,
              entry.encodedBodySize,
              entry.transferSize,
            ].join('-'),
          );
        phase = [phase, ...steps, ...wasm, code].join('/');
      }
      channel.postMessage({ attachmentFailure: { generation, phase } });
    },
    execution: { sessionDefinition: definition },
    openMemory: async () => {
      trace('memory');
      const client = await makeInMemorySQLite3();
      trace('ready');
      const step = client.sqlite3.step.bind(client.sqlite3);
      client.sqlite3.step = statement => {
        // Fail the committed read refresh after the durable final has advanced.
        if (
          failRefresh &&
          /^(commit|end)\b/i.test(client.sqlite3.sql(statement).trimStart())
        ) {
          failRefresh = false;
          refreshFaults++;
          throw new Error('Injected committed-model refresh failure');
        }
        return step(statement);
      };
      return client;
    },
    openStorage: async input =>
      (storage = await openWaSqliteNodeStorage({
        ...input,
        trace,
        namespace,
        sqliteWasmUrl,
        create: true,
      })),
  });
  channel.onmessage = async ({
    data,
  }: MessageEvent<{ id: string; action: string }>) => {
    if (!storage) return;
    try {
      const { db } = storage;
      if (data.action === 'fail') {
        await db.run(sql`CREATE TEMP TRIGGER fail_standalone_checkpoint BEFORE UPDATE OF aggregateIndex ON nodeMetadata
          WHEN NEW.aggregateIndex > OLD.aggregateIndex BEGIN SELECT RAISE(ABORT, 'injected standalone checkpoint failure'); END`);
      } else if (data.action === 'recover') {
        await db.run(sql`DROP TRIGGER fail_standalone_checkpoint`);
      } else if (data.action === 'fail-refresh') {
        failRefresh = true;
      } else if (data.action === 'fail-reset') {
        await db.run(sql`CREATE TEMP TRIGGER fail_standalone_reset BEFORE INSERT ON nodeMetadata
          BEGIN SELECT RAISE(ABORT, 'injected reset failure'); END`);
      } else if (data.action !== 'inspect') {
        return;
      }
      const [metadata] = await db.select().from(aggregateNodeMetadata);
      const [resource] = await db
        .select()
        .from(counterTable)
        .where(eq(counterTable.id, 'cnt_host'));
      const commands = await db
        .select()
        .from(aggregateNodeCommands)
        .orderBy(aggregateNodeCommands.nodeIndex);
      channel.postMessage({
        id: data.id,
        generation,
        steps,
        refreshFaults,
        reads: contractReads,
        backendRequests,
        metadata,
        folders: await db.select({ id: folderTable.id }).from(folderTable),
        sender: (
          await db.select({ sender: fileTable.senderUserId }).from(fileTable)
        )[0]?.sender,
        files: await db.select({ id: fileTable.id }).from(fileTable),
        amount: resource?.amount,
        commands,
      });
    } catch (error) {
      channel.postMessage({ id: data.id, error: String(error) });
    }
  };
  return {
    createApi: () =>
      new StandaloneSharedWorkerApi(
        runtime.attach,
        runtime.drainProgram,
        runtime.pushProgram,
        lease.ready,
        runtime.subscribeRecoveryNotices,
      ),
    async close(connections: { close(): void }) {
      channel.close();
      lease.preventOpening();
      await closeNodeStorageOwner({
        connections,
        synchronization: { stop: runtime.stop },
        storage: { close: runtime.closeStorage },
        namespace: lease,
      });
    },
  };
});
