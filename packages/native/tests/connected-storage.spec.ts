import { it } from '@effect/vitest';
import { publishedAggregateNodeTables } from '@zerospin/core/AggregateNode/storage/publishedAggregateNodeTables';
import { aggregateSessionRepoDbConfig } from '@zerospin/core/aggregateSession/aggregateSessionRepoDbConfig';
import { compileSqliteTableDefinition } from '@zerospin/core/drizzle/definition/compileSqliteTableDefinition';
import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { makeSqliteDrizzle } from '@zerospin/core/drizzle/make/makeSqliteDrizzle';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { expect, vi } from 'vitest';

import { gameSessionDefinition } from '../../../examples/tic-tac-toe/src/gameSessionDefinition.ts';
import { makeNativeNodeDb } from '../src/makeNativeNodeDb.ts';
import { openAggregateNativeNodeOwner } from '../src/openAggregateNativeNodeOwner.ts';
import { openPersistentAggregateReplica } from '../src/openPersistentAggregateReplica.ts';
import { connectedNativeReplicaVersion } from '../src/preflightConnectedNativeStorage.ts';

import {
  configuration,
  inputs,
  nativeFiles,
  openSession,
} from './connectedNative.ts';

const props = {
  ...inputs,
  getCredentials: null,
  onSynchronizationBlocked: vi.fn(),
  sessionDefinition: gameSessionDefinition,
  signal: new AbortController().signal,
};
const context = Context.makeUnsafe<unknown>(new Map());

it('refuses old Native Node and Session originals before a writable open or handoff', async () => {
  const { files, present, opened, key } = await nativeFiles();
  const node = files.get(`node_${key}`)!;
  const replica = files.get(`session_${key}`)!;
  const command = {
    commandName: 'createGame',
    payload: JSON.stringify({ id: 'gam_one' }),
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

it.effect(
  'refuses a current Native replica missing the savedPosition.gameId lookup before either writable open',
  () =>
    Effect.gen(function* () {
      const { files, present, opened, key } = yield* Effect.promise(() =>
        nativeFiles(),
      );
      const name = `session_${key}`;
      const config = makeResourceDbConfig({
        models: gameSessionDefinition.models,
        otherTables: aggregateSessionRepoDbConfig.tables,
      });
      const db = makeSqliteDrizzle(files.get(name)!, config);
      yield* provisionDb({ db, definition: config.definition });
      db.run(sql.raw(`PRAGMA user_version = ${connectedNativeReplicaVersion}`));
      present.add(name);
      const result = yield* Effect.exit(
        openAggregateNativeNodeOwner(props).pipe(Effect.provide(context)),
      );
      if (!Exit.isFailure(result)) {
        throw new Error('Expected Native storage refusal');
      }
      expect(Cause.squash(result.cause)).toMatchObject({
        code: 'native-session-storage-reset-required',
        message: expect.stringContaining('savedPosition'),
      });
      expect(opened.mock.calls).toEqual([[name, { readOnly: true }]]);
      expect(openSession).not.toHaveBeenCalled();
    }),
);

it.each(['registered', 'not-local'] as const)(
  'opens a fresh Native Node with one producer identity (%s)',
  async registration => {
    const local = registration === 'registered';
    const request = local
      ? { ...inputs.request, apiUrl: 'https://tic-tac-toe.zerospin.localhost' }
      : inputs.request;
    const { key, files, getSnapshot } = await nativeFiles(request);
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
              payload: JSON.stringify({ id: 'gam_one' }),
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
