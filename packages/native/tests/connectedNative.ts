import { readFileSync } from 'node:fs';

import SQLiteESMFactory from '@livestore/wa-sqlite/dist/wa-sqlite.mjs';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { makeInMemorySQLite3 } from '@zerospin/core/drizzle/make/makeInMemorySQLite3/makeInMemorySQLite3';
import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import * as rpc from '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession';
import type { GatewayApi } from '@zerospin/system-worker/GatewayApi/GatewayApi';
import { afterEach, vi } from 'vitest';

import { gameSessionDefinition } from '../../../examples/tic-tac-toe/src/gameSessionDefinition.ts';
import { decodeAggregateNativeSessionInputs } from '../src/decodeAggregateNativeSessionInputs.ts';
import * as native from '../src/openNativeSqlite.ts';

export const openSession = vi.fn();
const gateway: Pick<rpc.ISyncTargetApi<GatewayApi>, 'aggregate'> & Disposable =
  {
    aggregate: () => ({ authenticate: () => ({ openSession }) }),
    [Symbol.dispose]: () => undefined,
  };

const wasmBinary = readFileSync(
  new URL(import.meta.resolve('@livestore/wa-sqlite/dist/wa-sqlite.wasm')),
);

export const configuration = {
  apiUrl: 'https://game.test',
  publishableKey: 'pub_game',
  aggregateId: 'gam_one',
  claims: {
    aggregateId: 'gam_one',
    userId: 'user_one',
    instanceId: 'gam_one',
  },
  credentials: {},
};
export const inputs = decodeAggregateNativeSessionInputs({
  configuration,
  sessionDefinition: gameSessionDefinition,
});

const clients: ISqliteClient[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  openSession.mockReset();
  for (const client of clients.splice(0)) client.sqlite3.close(client.db);
});

// Keep the two persistent databases across opens and replace only the in-memory Node view.
export async function nativeFiles(request = inputs.request) {
  vi.spyOn(rpc, 'newSyncRpcSession').mockReturnValue(gateway);
  const definition = await makeAggregateNodeDefinition(
    request,
    inputs.claims,
    configuration.aggregateId,
  );
  const snapshot = {
    environment: request.apiUrl === configuration.apiUrl ? 'production' : 'dev',
    ...request,
    aggregateId: configuration.aggregateId,
    actorName: gameSessionDefinition.actorName,
    actorVersion: gameSessionDefinition.actorVersion,
    claims: inputs.claims,
    aggregateIndex: 0,
    dispositionChainHash: '0'.repeat(64),
    resolvedThrough: 0,
    resources: [],
  };
  const getSnapshot = vi.fn(async () => ({
    link: null,
    result: { _tag: 'Success', success: snapshot },
  }));
  openSession.mockReturnValue({ getSnapshot });
  const key = await sessionKey(definition.identity);
  const files = new Map<string, ISqliteClient>();
  async function create(name: string) {
    const client = await makeInMemorySQLite3(() =>
      SQLiteESMFactory({ wasmBinary }),
    );
    clients.push(client);
    files.set(name, {
      ...client,
      sqlite3: {
        ...client.sqlite3,
        statements: (db, query) =>
          client.sqlite3.statements(db, query, { unscoped: true }),
        close: () => {},
      },
    });
  }
  await create(`node_${key}`);
  await create(`session_${key}`);
  await create(':memory:');
  const present = new Set<string>();
  vi.spyOn(native, 'nativeSqliteExists').mockImplementation(name =>
    present.has(name),
  );
  const opened = vi
    .spyOn(native, 'openNativeSqlite')
    .mockImplementation((name, options) => {
      const client = files.get(name);
      if (!client) throw new Error(`Unexpected Native file ${name}`);
      if (!options?.readOnly) present.add(name);
      return client;
    });
  return {
    files,
    present,
    opened,
    key,
    getSnapshot,
    snapshot,
    freshView: () => create(':memory:'),
  };
}
