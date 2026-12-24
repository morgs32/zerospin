import { it } from '@effect/vitest';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { describe, expect, vi } from 'vitest';

import { makeNativeSession } from '../src/makeNativeSession.ts';
import { openAggregateNativeNodeOwner } from '../src/openAggregateNativeNodeOwner.ts';
import { openPersistentAggregateReplica } from '../src/openPersistentAggregateReplica.ts';
import { connectedNativeReplicaVersion } from '../src/preflightConnectedNativeStorage.ts';

import {
  connectedSession,
  game,
  inputs,
  nativeFiles,
} from './connectedNative.ts';

const props = {
  ...inputs,
  getCredentials: null,
  onSynchronizationBlocked: vi.fn(),
  sessionDefinition: game.sessionDefinition,
  signal: new AbortController().signal,
  storageVersion: connectedNativeReplicaVersion,
} as const;
const context = Context.makeUnsafe<unknown>(new Map());
const local = {
  ...inputs.request,
  apiUrl: 'https://tic-tac-toe.zerospin.localhost',
};
const incompatibleReplica = 'native-session-storage-reset-required';

describe('connected Native storage', () => {
  it('refuses a configured Aggregate outside the claims before file or network access', async () => {
    const { opened, openSession } = await nativeFiles();
    const configuration = { ...game.configuration, aggregateId: 'gam_other' };
    await expect(
      makeNativeSession({ ...game, configuration, changed: vi.fn() }),
    ).rejects.toMatchObject({ code: 'session-aggregate-selection-mismatch' });
    expect(opened).not.toHaveBeenCalled();
    expect(openSession).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'missing Node ledger',
      file: 'node',
      inspected: ['nodeName'],
      fault: sql`DROP TABLE applied_migrations`,
      failure: { code: 'node-storage-upgrade-ledger-missing' },
    },
    {
      name: 'old Session without a Node file',
      replicaOnly: true,
      inspected: ['replicaName'],
      file: 'replica',
      fault: sql`PRAGMA user_version = 11`,
      failure: { code: incompatibleReplica },
    },
    {
      name: 'missing savedPosition.gameId lookup',
      inspected: ['nodeName', 'replicaName'],
      file: 'replica',
      fault: sql`DROP INDEX node_reference_savedPosition_gameId`,
      failure: {
        code: incompatibleReplica,
        message: expect.stringContaining('savedPosition'),
      },
    },
    {
      name: 'same-version replica enforcing savedPosition.gameId',
      inspected: ['nodeName', 'replicaName'],
      file: 'replica',
      fault: [
        sql`DROP TABLE savedPosition`,
        sql`CREATE TABLE savedPosition (
          id TEXT PRIMARY KEY NOT NULL,
          createdAt INTEGER NOT NULL,
          updatedAt INTEGER NOT NULL,
          gameId TEXT NOT NULL REFERENCES game(id),
          content TEXT NOT NULL
        )`,
        sql`CREATE INDEX node_reference_savedPosition_gameId ON savedPosition(gameId)`,
      ],
      failure: {
        code: incompatibleReplica,
        message: expect.stringContaining('foreign keys differ'),
      },
    },
    {
      name: 'missing Session metadata',
      file: 'replica',
      fault: sql`DELETE FROM sessionMetadata`,
      failure: { code: incompatibleReplica },
    },
    {
      name: 'ambiguous Session metadata',
      file: 'replica',
      fault: sql`INSERT INTO sessionMetadata
        SELECT 'sesn_other', lastSessionIndex, afterNodeIndex, aggregateIndex, dispositionChainHash
        FROM sessionMetadata`,
      failure: { code: 'session-metadata-ambiguous' },
    },
  ] as const)('preserves both originals on $name', async row => {
    const native = await connectedSession();
    const { session, opened, openSession, nodeName } = native;
    session.stage('createGame', { id: 'gam_one' });
    await native.allocation;
    await session.dispose();
    await native.deliver();
    await native.freshView();
    if ('replicaOnly' in row) {
      native.present.delete(nodeName);
    }
    for (const statement of [row.fault].flat()) {
      await native[row.file].run(statement);
    }
    const read = () =>
      Promise.all([
        native.node.all(sql`SELECT * FROM commands`),
        native.replica.all(sql`SELECT * FROM commands`),
        native.replica.all(sql`SELECT * FROM sessionMetadata`),
      ]);
    const retained = await read();
    expect(retained[0]).toHaveLength(1);
    expect(retained[1]).toHaveLength(1);
    opened.mockClear();
    openSession.mockClear();
    await expect(
      makeNativeSession({ ...game, changed: vi.fn() }),
    ).rejects.toMatchObject(row.failure);
    if ('inspected' in row) {
      expect(opened.mock.calls).toEqual(
        row.inspected.map(file => [native[file], { readOnly: true }]),
      );
    }
    expect(openSession).not.toHaveBeenCalled();
    expect(await read()).toEqual(retained);
  });

  it.each([
    { name: 'production', request: inputs.request, registrations: 0 },
    { name: 'local', request: local, registrations: 1 },
  ])(
    'binds one producer through $name startup',
    async ({ request, registrations }) => {
      const native = await connectedSession(request);
      const { node, replica, openSession, registerNode, getSnapshot } = native;
      const { nodeId, aggregateIndex } = native.snapshots[0]!.metadata;
      expect(aggregateIndex).toBe(0);
      expect(openSession).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ expectedClaims: inputs.claims }),
      );
      expect(registerNode).toHaveBeenCalledTimes(registrations);
      for (const call of registerNode.mock.calls) {
        expect(call).toMatchObject([{ args: [{ nodeId, create: true }] }]);
      }
      expect(getSnapshot).toHaveBeenCalledTimes(1 + registrations);
      for (const call of getSnapshot.mock.calls) {
        expect(call).toMatchObject([{ args: [{ nodeId }] }]);
      }
      expect(await node.values(sql`PRAGMA user_version`)).toEqual([[25]]);
      expect(await replica.values(sql`PRAGMA user_version`)).toEqual([[12]]);

      const staged = native.session.stage('createGame', { id: 'gam_one' });
      const { commandCoverage, producer } = await native.allocation;
      const { sessionId } = commandCoverage[0]!;
      expect(sessionId).toMatch(/^sesn_/);
      expect(staged).toMatchObject({ success: { sessionId, sessionIndex: 1 } });
      expect(await producer.nextPush()).toMatchObject({
        id: null,
        nodeId,
        pushIndex: 1,
        sessionId,
      });
      await native.deliver();
    },
  );

  it('refuses a changed local history between registration and baseline installation', async () => {
    const { node, getSnapshot, snapshot, registerNode } =
      await nativeFiles(local);
    const developmentHistory = {
      id: crypto.randomUUID(),
      systemId: 'game',
      replaced: [],
    };
    const success = { ...snapshot, developmentHistory };
    getSnapshot.mockResolvedValueOnce({
      link: null,
      result: { _tag: 'Success', success },
    });
    const configuration = { ...game.configuration, apiUrl: local.apiUrl };
    await expect(
      makeNativeSession({ ...game, configuration, changed: vi.fn() }),
    ).rejects.toMatchObject({ code: 'node-development-history-mismatch' });
    expect(registerNode).toHaveBeenCalledOnce();
    expect(
      await node.values(
        sql`SELECT aggregateIndex, dispositionChainHash FROM nodeMetadata`,
      ),
    ).toEqual([[null, null]]);
  });

  it.effect.each([
    { field: 'aggregateIndex', metadata: { aggregateIndex: null } },
    { field: 'dispositionChainHash', metadata: { dispositionChainHash: null } },
    { field: 'stored aggregateId', metadata: { aggregateId: 'gam_other' } },
    { field: 'owner identity', bound: { publishableKey: 'pub_other' } },
    { field: 'lock', lock: { ...inputs.request.lock, contracts: {} } },
    { field: 'systemName', changed: { systemName: 'other' } },
    { field: 'aggregateName', changed: { aggregateName: 'other' } },
    { field: 'aggregateVersion', changed: { aggregateVersion: 4 } },
    { field: 'sessionName', changed: { sessionName: 'other' } },
    { field: 'actorName', changed: { actorName: 'other' } },
    { field: 'actorVersion', changed: { actorVersion: 4 } },
    { field: 'claimed aggregateId', claims: { aggregateId: 'gam_other' } },
    { field: 'storage key', key: 'other' },
    {
      field: 'claimed user',
      claims: { userId: 'user_other' },
      code: 'session-claims-mismatch',
    },
  ])('refuses mismatched $field before opening the replica', row =>
    Effect.gen(function* () {
      const { opened, openSession } = yield* Effect.promise(() =>
        nativeFiles(),
      );
      const owner = yield* openAggregateNativeNodeOwner(props);
      const snapshot = yield* Effect.promise(() => owner.node.snapshot());
      const identity = { ...snapshot.identity, ...row.changed };
      const key =
        row.key ?? (yield* Effect.promise(() => sessionKey(identity)));
      vi.spyOn(owner.node, 'snapshot').mockResolvedValueOnce({
        ...snapshot,
        identity,
        metadata: { ...snapshot.metadata, ...row.metadata },
      });
      opened.mockClear();
      openSession.mockClear();
      const definition = {
        identity: { ...identity, ...row.bound },
        lock: row.lock ?? owner.definition.lock,
      };
      const result = yield* Effect.exit(
        openPersistentAggregateReplica({
          ...props,
          claims: { ...inputs.claims, ...row.claims },
          owner: { ...owner, key, definition },
        }),
      );
      if (!Exit.isFailure(result)) throw new Error('Expected replica refusal');
      expect(Cause.squash(result.cause)).toMatchObject({
        code: row.code ?? 'native-session-identity-mismatch',
      });
      expect(opened).not.toHaveBeenCalled();
      expect(openSession).not.toHaveBeenCalled();
    }).pipe(Effect.provide(NanoIdFactory), Effect.provide(context)),
  );
});
