import { readFileSync } from 'node:fs';

import SQLiteESMFactory from '@livestore/wa-sqlite/dist/wa-sqlite.mjs';
import { makeAggregateNodeDefinition } from '@zerospin/browser/AggregateNode/makeAggregateNodeDefinition';
import { publishedAggregateNodeTables } from '@zerospin/core/AggregateNode/storage/publishedAggregateNodeTables';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { compileSqliteTableDefinition } from '@zerospin/core/drizzle/definition/compileSqliteTableDefinition';
import { makeInMemorySQLite3 } from '@zerospin/core/drizzle/make/makeInMemorySQLite3/makeInMemorySQLite3';
import type { ISqliteClient } from '@zerospin/core/drizzle/types';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, expect, it, vi } from 'vitest';

import { gameSessionDefinition } from '../../../examples/tic-tac-toe/src/gameSessionDefinition.ts';
import { decodeAggregateNativeSessionInputs } from '../src/decodeAggregateNativeSessionInputs.ts';
import { makeNativeNodeDb } from '../src/makeNativeNodeDb.ts';
import { openAggregateNativeNodeOwner } from '../src/openAggregateNativeNodeOwner.ts';
import * as native from '../src/openNativeSqlite.ts';
import { openPersistentAggregateReplica } from '../src/openPersistentAggregateReplica.ts';
import { connectedNativeReplicaVersion } from '../src/preflightConnectedNativeStorage.ts';

const openSession = vi.hoisted(() => vi.fn());
vi.mock(
  '@zerospin/core/utils/getApi/newSyncRpcSession/newSyncRpcSession',
  () => ({
    newSyncRpcSession: () => ({
      aggregate: () => ({ authenticate: () => ({ openSession }) }),
      [Symbol.dispose]: () => undefined,
    }),
  }),
);

const wasmBinary = readFileSync(
  new URL(import.meta.resolve('@livestore/wa-sqlite/dist/wa-sqlite.wasm')),
);
const openMemory = () =>
  makeInMemorySQLite3(() => SQLiteESMFactory({ wasmBinary }));
const configuration = {
  apiUrl: 'https://game.test',
  publishableKey: 'pub_game',
  aggregateId: 'game_one',
  claims: {
    aggregateId: 'game_one',
    userId: 'user_one',
    instanceId: 'game_one',
  },
  credentials: {},
};
const inputs = decodeAggregateNativeSessionInputs({
  configuration,
  sessionDefinition: gameSessionDefinition,
});
const props = {
  ...inputs,
  sessionDefinition: gameSessionDefinition,
  signal: new AbortController().signal,
};

const clients: ISqliteClient[] = [];
const context = Context.makeUnsafe<unknown>(new Map());
afterEach(() => {
  vi.restoreAllMocks();
  openSession.mockReset();
  for (const client of clients.splice(0)) client.sqlite3.close(client.db);
});

async function nativeFiles(request = inputs.request) {
  const definition = await makeAggregateNodeDefinition(
    request,
    inputs.claims,
    configuration.aggregateId,
  );
  const key = await sessionKey(definition.identity);
  const files = new Map<string, ISqliteClient>();
  for (const name of [`node_${key}`, `session_${key}`, ':memory:']) {
    const client = await openMemory();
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
  return { files, present, opened, key };
}

it('refuses old Native Node and Session originals before a writable open or handoff', async () => {
  const { files, present, opened, key } = await nativeFiles();
  const node = files.get(`node_${key}`)!;
  const replica = files.get(`session_${key}`)!;
  const command = {
    commandName: 'createGame',
    payload: JSON.stringify({ id: 'game_one' }),
    stagingOutcome: { result: null, completedAt: '2026-12-05T00:00:00.000Z' },
    sessionIndex: 1,
  };
  const nodeCommands = publishedAggregateNodeTables.commands;
  node.sqlite3.exec(
    node.db,
    compileSqliteTableDefinition(nodeCommands).createTable,
  );
  await makeNativeNodeDb(node)
    .insert(nodeCommands)
    .values({
      ...command,
      nodeIndex: 1,
      sessionId: 'sesn_old',
      pushIndex: 1,
      claims: configuration.claims,
    });
  node.sqlite3.exec(node.db, 'PRAGMA user_version = 22');
  const sessionCommands = aggregateSessionRepoDbConfig.schema.commands;
  replica.sqlite3.exec(
    replica.db,
    compileSqliteTableDefinition(sessionCommands).createTable,
  );
  await makeNativeNodeDb(replica)
    .insert(sessionCommands)
    .values({
      ...command,
      stagingOutcome: JSON.stringify(command.stagingOutcome),
    });
  replica.sqlite3.exec(replica.db, 'PRAGMA user_version = 11');
  for (const [name, code] of [
    [`node_${key}`, 'node-storage-upgrade-ledger-missing'],
    [`session_${key}`, 'native-session-storage-reset-required'],
  ] as const) {
    present.clear();
    present.add(name);
    opened.mockClear();
    const result = await Effect.runPromiseExitWith(context)(
      openAggregateNativeNodeOwner(props).pipe(Effect.scoped),
    );
    if (!Exit.isFailure(result)) {
      throw new Error('Expected Native storage refusal');
    }
    expect(Cause.squash(result.cause)).toMatchObject({ code });
    expect(opened.mock.calls).toEqual([[name, { readOnly: true }]]);
  }
  expect(openSession).not.toHaveBeenCalled();
});

it.each(['registered', 'not-local'] as const)(
  'opens a fresh Native Node with one producer identity (%s)',
  async registration => {
    const local = registration === 'registered';
    const request = local
      ? { ...inputs.request, apiUrl: 'https://tic-tac-toe.zerospin.localhost' }
      : inputs.request;
    const { key, files } = await nativeFiles(request);
    const snapshot = {
      environment: local ? 'dev' : 'production',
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
    const registerNode = vi.fn(async () => ({
      link: null,
      result: { _tag: 'Success', success: 'registered' },
    }));
    openSession.mockReturnValue({ getSnapshot, registerNode });
    await Effect.runPromiseWith(context)(
      Effect.gen(function* () {
        const owner = yield* openAggregateNativeNodeOwner({
          ...props,
          request,
        });
        const replica = yield* openPersistentAggregateReplica({
          ...props,
          owner,
          storageVersion: connectedNativeReplicaVersion,
        });
        expect(replica.sessionId).toMatch(/^sesn_/);
        const current = yield* Effect.promise(() => owner.node.snapshot());
        expect(current.metadata.aggregateIndex).toBe(0);
        expect(openSession).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({ expectedClaims: inputs.claims }),
        );
        const { nodeId } = current.metadata;
        expect(getSnapshot).toHaveBeenCalledTimes(local ? 2 : 1);
        expect(getSnapshot).toHaveBeenNthCalledWith(
          1,
          expect.objectContaining({ args: [{ nodeId }] }),
        );
        if (local) {
          expect(registerNode).toHaveBeenCalledWith(
            expect.objectContaining({ args: [{ nodeId, create: true }] }),
          );
          expect(getSnapshot).toHaveBeenNthCalledWith(
            2,
            expect.objectContaining({ args: [{ nodeId }] }),
          );
        } else {
          expect(registerNode).not.toHaveBeenCalled();
        }
        const nodeDb = makeNativeNodeDb(files.get(`node_${key}`)!);
        expect(
          yield* Effect.promise(() => nodeDb.values(sql`PRAGMA user_version`)),
        ).toEqual([[25]]);
        expect(replica.db.values(sql`PRAGMA user_version`)).toEqual([[12]]);
        yield* Effect.promise(() =>
          owner.node.accept(
            {
              id: null,
              nodeId: null,
              nodeIndex: null,
              pushIndex: null,
              sessionId: replica.sessionId,
              sessionIndex: 1,
              kind: 'actor',
              aggregateId: configuration.aggregateId,
              aggregateName: gameSessionDefinition.aggregateName,
              aggregateVersion: gameSessionDefinition.aggregateVersion,
              actorName: gameSessionDefinition.actorName,
              actorVersion: gameSessionDefinition.actorVersion,
              sessionName: gameSessionDefinition.sessionName,
              claims: inputs.claims,
              commandName: 'createGame',
              contractVersion: 1,
              payload: JSON.stringify({ id: 'game_one' }),
              stagingOutcome: {
                result: null,
                completedAt: '2026-12-05T00:00:00.000Z',
              },
            },
            current.metadata.nodeId,
          ),
        );
        expect(
          yield* Effect.promise(() => owner.node.nextPush()),
        ).toMatchObject({
          id: null,
          pushIndex: 1,
          sessionId: replica.sessionId,
        });
      }).pipe(Effect.scoped, Effect.provide(NanoIdFactory)),
    );
  },
);
