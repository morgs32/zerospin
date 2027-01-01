import { it } from '@effect/vitest';
import { sessionKey } from '@zerospin/core/Node/sessionKey';
import { NanoIdFactory } from '@zerospin/core/utils/NanoIdFactory';
import { makeZerospinError } from '@zerospin/error';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { describe, expect, vi } from 'vitest';

import { makeNativeSession } from '../src/makeNativeSession.ts';
import { openAggregateNativeNodeOwner } from '../src/openAggregateNativeNodeOwner.ts';
import { openPersistentAggregateReplica } from '../src/openPersistentAggregateReplica.ts';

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
} as const;
const context = Context.makeUnsafe<unknown>(new Map());
const local = {
  ...inputs.request,
  apiUrl: 'https://tic-tac-toe.zerospin.localhost',
};
const incompatibleReplica = 'native-session-storage-reset-required';

describe('connected Native storage', () => {
  it('refuses undeclared identity fields before file or network access', async () => {
    const { opened, openSession } = await nativeFiles();
    const configuration = {
      ...game.configuration,
      identity: { ...game.configuration.identity, role: 'admin' },
    };
    await expect(
      makeNativeSession({ ...game, configuration, changed: vi.fn() }),
    ).rejects.toMatchObject({ code: 'session-identity-binding-invalid' });
    expect(opened).not.toHaveBeenCalled();
    expect(openSession).not.toHaveBeenCalled();
  });

  it('opens a genuinely empty binding database', async () => {
    const native = await nativeFiles();
    native.present.add('native_sessions');
    const session = await makeNativeSession({ ...game, changed: vi.fn() });
    try {
      expect(session.snapshot()).toMatchObject({
        initialized: true,
        node: { pushIndex: 0 },
      });
    } finally {
      await session.dispose();
    }
  });

  it('requires a verified ticket proof before opening any writable file', async () => {
    const native = await nativeFiles();
    native.openSession.mockReturnValueOnce({
      createWebSocketTicket: async () => ({
        link: null,
        result: {
          _tag: 'Success',
          success: { ...native.snapshot, ticket: 'missing-proof' },
        },
      }),
    });
    await expect(
      makeNativeSession({ ...game, changed: vi.fn() }),
    ).rejects.toMatchObject({
      code: 'session-identity-binding-invalid',
    });
    expect(native.opened).not.toHaveBeenCalled();
    expect(native.readResourceChanges).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'different identity',
      claims: { identity: { userId: 'user_other' } },
      code: 'session-claims-mismatch',
    },
    {
      name: 'different projection',
      claims: { projection: { userId: 'user_other' } },
      code: 'session-identity-binding-invalid',
    },
    {
      name: 'private policy claims',
      claims: { claims: { role: 'admin' } },
      code: 'session-identity-binding-invalid',
    },
  ])(
    'rejects a ticket with $name before installing a checkpoint',
    async ({ claims, code }) => {
      const native = await nativeFiles();
      native.createWebSocketTicket.mockResolvedValueOnce({
        link: null,
        result: {
          _tag: 'Success',
          success: {
            ...native.snapshot,
            claims: { ...inputs.claims, ...claims },
            ticket: 'native-invalid-ticket',
            openProof: { signature: 'native-proof', expiresAt: null },
          },
        },
      });
      await expect(
        makeNativeSession({ ...game, changed: vi.fn() }),
      ).rejects.toMatchObject({ code });
      expect(native.present.has('native_sessions')).toBe(false);
      expect(native.present.has(native.replicaName)).toBe(false);
      expect(native.opened).not.toHaveBeenCalled();
      expect(native.readResourceChanges).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      name: 'missing producer for a retained replica',
      replicaOnly: true,
      file: 'replica',
      fault: [],
      failure: { code: incompatibleReplica },
    },
    {
      name: 'missing verified binding for a checkpoint',
      missingBinding: true,
      file: 'node',
      fault: [],
      failure: { code: incompatibleReplica },
    },
    {
      name: 'incompatible shared Node commands',
      file: 'node',
      fault: sql`DROP INDEX commands_original_id`,
      failure: { code: 'node-storage-upgrade-schema-mismatch' },
    },
    {
      name: 'incompatible Node game layout',
      file: 'node',
      fault: sql`ALTER TABLE game ADD COLUMN obsolete TEXT`,
      failure: { code: 'node-storage-upgrade-schema-mismatch' },
    },
    {
      name: 'changed Game materialization with unchanged columns',
      file: 'node',
      fault: sql`UPDATE aggregateView SET declarations = json_set(declarations, '$.tables.game', 'obsolete')`,
      failure: { code: 'node-storage-upgrade-schema-mismatch' },
    },
    {
      name: 'changed stored projection with current model declarations',
      file: 'node',
      fault: sql`UPDATE aggregateView SET declarations = json_set(declarations, '$.projection', json_object('userId', 'user_one'))`,
      failure: { code: 'node-storage-upgrade-schema-mismatch' },
    },
    {
      name: 'missing Node read baseline',
      file: 'node',
      fault: sql`DROP TABLE aggregateView`,
      failure: { code: 'node-storage-upgrade-schema-mismatch' },
    },
    {
      name: 'missing Node ledger',
      file: 'node',
      fault: sql`DROP TABLE applied_migrations`,
      failure: { code: 'node-storage-upgrade-ledger-missing' },
    },
    {
      name: 'old Session without a Node file',
      replicaOnly: true,
      file: 'replica',
      fault: sql`PRAGMA user_version = 11`,
      failure: { code: incompatibleReplica },
    },
    {
      name: 'missing savedPosition.gameId lookup',
      file: 'replica',
      fault: sql`DROP INDEX node_reference_savedPosition_gameId`,
      failure: {
        code: incompatibleReplica,
        message: expect.stringContaining('savedPosition'),
      },
    },
    {
      name: 'same-version replica enforcing savedPosition.gameId',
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
    if ('missingBinding' in row) native.present.delete('native_sessions');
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
    expect(opened.mock.calls.length).toBeGreaterThan(0);
    expect(opened.mock.calls.every(([, options]) => options?.readOnly)).toBe(
      true,
    );
    expect(openSession).not.toHaveBeenCalled();
    expect(await read()).toEqual(retained);
  });

  it('repairs a damaged confirmed checkpoint without replacing the producer', async () => {
    const native = await connectedSession();
    const { session, node, readResourceChanges } = native;
    const originalNodeId = native.snapshots[0]!.metadata.nodeId;
    session.stage('createGame', { id: 'gam_one' });
    await native.allocation;
    await session.dispose();
    await native.deliver();
    await native.freshView();
    const originals = await node.all(sql`SELECT * FROM commands`);
    expect(originals).toHaveLength(1);
    await node.run(sql`UPDATE nodeMetadata SET dispositionChainHash = NULL`);
    readResourceChanges.mockClear();
    vi.stubGlobal('navigator', { onLine: true });

    const repaired = await makeNativeSession({ ...game, changed: vi.fn() });
    try {
      expect(readResourceChanges).toHaveBeenCalledExactlyOnceWith({
        afterIndex: null,
      });
      expect(repaired.snapshot()).toMatchObject({
        initialized: true,
        node: { nodeId: originalNodeId, pushIndex: 1 },
      });
      expect(
        await node.values(
          sql`SELECT aggregateIndex, dispositionChainHash FROM nodeMetadata`,
        ),
      ).toEqual([[0, '0'.repeat(64)]]);
      expect(await node.all(sql`SELECT * FROM commands`)).toEqual(originals);
    } finally {
      await repaired.dispose();
    }
  });

  it.each([
    { name: 'production', request: inputs.request, registrations: 1 },
    { name: 'local', request: local, registrations: 1 },
  ])(
    'binds one producer through $name startup',
    async ({ request, registrations }) => {
      const native = await connectedSession(request);
      const { node, replica, openSession, registerNode, readResourceChanges } =
        native;
      const { nodeId, aggregateIndex } = native.snapshots[0]!.metadata;
      expect(aggregateIndex).toBe(0);
      expect(openSession).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ expectedClaims: inputs.claims }),
      );
      expect(openSession).toHaveBeenCalledOnce();
      expect(native.renewSession).toHaveBeenCalledWith(
        expect.objectContaining({
          openProof: { signature: 'native-proof', expiresAt: null },
          expectedClaims: inputs.claims,
        }),
      );
      expect(registerNode).toHaveBeenCalledTimes(registrations);
      for (const call of registerNode.mock.calls) {
        expect(call).toMatchObject([{ args: [{ nodeId, create: true }] }]);
      }
      expect(readResourceChanges).toHaveBeenCalledExactlyOnceWith({
        afterIndex: null,
      });
      expect(await node.values(sql`PRAGMA user_version`)).toEqual([[26]]);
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

  it('refuses a replaced local history at registration before reading the selection', async () => {
    const { node, readResourceChanges, registerNode } =
      await nativeFiles(local);
    registerNode.mockResolvedValueOnce({
      link: null,
      result: {
        _tag: 'Failure',
        failure: makeZerospinError('node-development-history-mismatch'),
      },
    });
    const configuration = { ...game.configuration, apiUrl: local.apiUrl };
    await expect(
      makeNativeSession({ ...game, configuration, changed: vi.fn() }),
    ).rejects.toMatchObject({ code: 'node-development-registration-stale' });
    expect(registerNode).toHaveBeenCalledOnce();
    expect(readResourceChanges).not.toHaveBeenCalled();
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
      claims: { identity: { userId: 'user_other' } },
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
