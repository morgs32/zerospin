import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeConfig } from '@zerospin/core/system/make/makeConfig';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData } from '@zerospin/core/system/types';
import { emptyTelemetryBatch, type IRpcEnvelope } from '@zerospin/logger';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  listDurableObjectIds,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { eq } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, expect, vi } from 'vitest';

import { aggregateActorChainNameUtils } from '../../src/AggregateActorChain/aggregateActorChainName.ts';
import { getAggregateActorChain } from '../../src/AggregateActorChain/getAggregateActorChain.ts';
import { AggregateActorVersionArchive } from '../../src/AggregateActorVersionArchive/AggregateActorVersionArchive.ts';
import { aggregateActorVersionArchiveNameUtils } from '../../src/AggregateActorVersionArchive/aggregateActorVersionArchiveName.ts';
import { AggregateActorVersionChain } from '../../src/AggregateActorVersionChain/AggregateActorVersionChain.ts';
import { aggregateActorVersionChainNameUtils } from '../../src/AggregateActorVersionChain/aggregateActorVersionChainName.ts';
import type { AggregateActorVersionRepo } from '../../src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts';
import { aggregateActorVersionRepoNameUtils } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { AggregateApi } from '../../src/AggregateApi/AggregateApi.ts';
import { aggregateChainNameUtils } from '../../src/AggregateChain/aggregateChainName.ts';
import type { IAdmittedAggregateCommand } from '../../src/AggregateChain/types.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { aggregateProjectionDbConfig } from '../../src/aggregateProjection/aggregateProjectionDbConfig.ts';
import { AggregateExposedPublicationSchema } from '../../src/aggregateSessionChain/aggregateExposedPublication.ts';
import { AggregateVersionArchive } from '../../src/AggregateVersionArchive/AggregateVersionArchive.ts';
import { aggregateVersionArchiveNameUtils } from '../../src/AggregateVersionArchive/aggregateVersionArchiveName.ts';
import { AggregateVersionChain } from '../../src/AggregateVersionChain/AggregateVersionChain.ts';
import { aggregateVersionChainNameUtils } from '../../src/AggregateVersionChain/aggregateVersionChainName.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import {
  configureAuthoredWorker,
  getAuthoredSystemSpecHash,
  requireAuthoredWorkerConfig,
} from '../../src/workerConfiguration/workerConfiguration.ts';
import { testIn } from '../workerdProject.ts';

import { system } from './system.ts';

const it = testIn('aggregate-history-fanout');
const testAggregateChain = testIn('aggregate-history-fanout-root');

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

const release = { aggregateName: 'account', aggregateVersion: 1 };
const actor = { actorName: 'viewer', actorVersion: 1 };
const receive = {
  ...release,
  commandName: 'receiveCommand',
  contractVersion: 1,
  payload: '{}',
};
const declaration = system.aggregates.account.releases[1].actors.viewer;
const aggregateSessionLock = makeAggregateSessionLock({
  identity: declaration.authentication.identity,
  ...release,
  ...actor,
  sessionName: 'viewer',
  claimsSchema: declaration.claimsSchema,
  contracts: declaration.contracts,
  models: declaration.session.exposedModels,
  modelNames: [],
});

async function registerAccount() {
  const catalog = env.SYSTEM_REPO.getByName('system');
  const { result } = await catalog.registerSystemSpec({
    spec: makeSystemSpec({ system }),
  });
  if (result._tag === 'Failure') throw new Error(result.failure.message);
  return catalog;
}

const accountKey = (aggregateId: string) => ({
  systemId: getInstanceSystemId(),
  aggregateName: release.aggregateName,
  aggregateId,
});
const versionKey = (id: string) => ({
  ...accountKey(id),
  aggregateVersion: release.aggregateVersion,
});
const aggregateChain = (id: string) =>
  env.AGGREGATE_CHAIN.getByName(
    Effect.runSync(aggregateChainNameUtils.makeName(accountKey(id))),
  );
const versionChain = (id: string) =>
  env.AGGREGATE_VERSION_CHAIN.getByName(
    Effect.runSync(aggregateVersionChainNameUtils.makeName(versionKey(id))),
  );
const versionRepo = (id: string) =>
  env.AGGREGATE_VERSION_REPO.getByName(
    Effect.runSync(aggregateVersionRepoNameUtils.makeName(versionKey(id))),
  );
const versionArchive = (id: string, firstAggregateIndex: number) =>
  env.AGGREGATE_VERSION_ARCHIVE.getByName(
    Effect.runSync(
      aggregateVersionArchiveNameUtils.makeName({
        ...versionKey(id),
        firstAggregateIndex,
      }),
    ),
  );

function viewer(aggregateId: string, userId = 'one') {
  const claims = {
    aggregateId,
    identity: { userId },
    claims: {},
    projection: {},
    identityBindings: {},
  };
  const key = {
    ...versionKey(aggregateId),
    ...actor,
    identity: claims.identity,
  };
  const repoName = Effect.runSync(
    aggregateActorVersionRepoNameUtils.makeName(key),
  );
  const repo = env.AGGREGATE_ACTOR_VERSION_REPO.getByName(repoName);
  const socketKey = {
    ...versionKey(aggregateId),
    ...actor,
    projection: claims.projection,
  };
  const history = env.AGGREGATE_ACTOR_VERSION_CHAIN.getByName(
    Effect.runSync(aggregateActorVersionChainNameUtils.makeName(socketKey)),
  );
  const browserHistory: Pick<AggregateActorVersionChain, 'getBrowserCommands'> =
    history;
  const snapshotRequest = {
    aggregateId,
    aggregateName: key.aggregateName,
    ...actor,
    claims,
    sessionName: 'viewer',
    nodeId: null,
  };
  const projection = () =>
    runInDurableObject(repo, ({ db }) => {
      const { materializationHead, exposedCommandOutbox } =
        aggregateProjectionDbConfig.schema;
      return {
        head: db.select().from(materializationHead).get()?.aggregateIndex,
        pending: db.select().from(exposedCommandOutbox).all().length,
      };
    });
  const retained = () =>
    runInDurableObject(history, ({ db, schema }) => ({
      archived: db.select().from(schema.archiveFanoutSubscribers).get()
        ?.acknowledgedAggregateIndex,
      public: db.select().from(schema.exposedCommands).all().length,
      private: db.select().from(schema.commandResolutions).all().length,
    }));
  return {
    key,
    claims,
    repoName,
    socketKey,
    repo,
    history,
    browserHistory,
    snapshotRequest,
    projection,
    retained,
  };
}

function viewerRequest(
  claims: ReturnType<typeof viewer>['claims'],
  nodeId: string | null,
  query = '',
) {
  return new Request('https://actor.example/connect' + query, {
    headers: {
      Upgrade: 'websocket',
      'x-zerospin-producer': JSON.stringify(nodeId),
      'x-zerospin-claims': JSON.stringify(claims),
      'x-zerospin-aggregate-session-lock': JSON.stringify(aggregateSessionLock),
    },
  });
}

function observeSocket({ webSocket: socket }: Response) {
  if (!socket) throw new Error('Expected an Aggregate Actor WebSocket');
  const frames: (typeof AggregateSocketServerMessageSchema.Type)[] = [];
  const decode = Schema.decodeUnknownSync(
    Schema.fromJsonString(AggregateSocketServerMessageSchema),
  );
  let closed: number | undefined;
  socket.addEventListener('message', event => {
    frames.push(decode(event.data));
  });
  socket.addEventListener('close', event => {
    closed = event.code;
  });
  socket.accept();
  return { socket, frames, closed: () => closed };
}

async function initializeActorProjection(
  repo: ReturnType<typeof viewer>['repo'],
) {
  await repo.awaitStartup();
  await runDurableObjectAlarm(repo);
  await expect
    .poll(async () => (await repo.getInitializationStatus()).result)
    .toEqual({
      _tag: 'Success',
      success: { status: 'ready' },
    });
}

it('blocks retirement through a cached Aggregate session snapshot and retains its published history after retirement', async () => {
  const catalog = await registerAccount();
  const { key, history, browserHistory, repoName, repo } =
    viewer('acc_retireSnapshot');
  const api = new AggregateApi({
    ...release,
    ...actor,
    systemName: system.name,
  });
  const access = await api.authenticate({
    aggregateId: key.aggregateId,
    credentials: { userId: 'one' },
  });
  const session = await access.openSession({
    sessionName: 'viewer',
    aggregateSessionLock,
  });
  await initializeActorProjection(repo);
  const source = aggregateChain(key.aggregateId);
  const admitted = await source.admitFromServiceChain({
    source: { systemId: key.systemId, serviceName: 'dispatcher' },
    position: { sourceIndex: 1, operationIndex: 0 },
    command: { ...receive, aggregateId: key.aggregateId },
  });
  if (admitted.result._tag === 'Failure') {
    expect.fail(admitted.result.failure.message);
  }
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect
    .poll(
      async () =>
        (await history.getCheckpoint({ aggregateIndex: 1 })).result._tag,
    )
    .toBe('Success');

  const resume = Promise.withResolvers<void>();
  const getCheckpoint = AggregateActorVersionChain.prototype.getCheckpoint;
  const checkpoint = vi
    .spyOn(AggregateActorVersionChain.prototype, 'getCheckpoint')
    .mockImplementation(
      async function (this: AggregateActorVersionChain, props) {
        await resume.promise;
        return getCheckpoint.call(this, props);
      },
    );
  const snapshot = session.getSnapshot({
    args: [{ nodeId: null }],
    traceContext: null,
  });
  try {
    await expect.poll(() => checkpoint.mock.calls.length).toBe(1);
    expect((await catalog.retireRelease(release)).result).toMatchObject({
      _tag: 'Success',
      success: {
        status: 'blocked',
        release,
        blockers: [
          {
            status: 'active',
            repoType: 'AggregateActorVersionRepo',
            repoName,
            durableObjectId:
              env.AGGREGATE_ACTOR_VERSION_REPO.idFromName(repoName).toString(),
            reads: [{ method: 'getSnapshot', count: 1 }],
          },
        ],
      },
    });
  } finally {
    resume.resolve();
    await snapshot;
    checkpoint.mockRestore();
  }
  expect((await snapshot).result).toMatchObject({
    _tag: 'Success',
    success: { aggregateIndex: 1 },
  });
  expect((await catalog.retireRelease(release)).result).toEqual({
    _tag: 'Success',
    success: { status: 'retired', release },
  });
  expect(
    (
      await session.getSnapshot({
        args: [{ nodeId: null }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-access-unavailable' },
  });
  expect(
    (
      await session.getBrowserCommands({
        args: [{ aggregateVersion: 1, afterAggregateIndex: 0 }],
        traceContext: null,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-access-unavailable' },
  });
  expect(
    (await browserHistory.getBrowserCommands({ afterAggregateIndex: 0 }))
      .result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      tip: 1,
      commands: [{ id: admitted.result.success.id }],
    },
  });
});

it('rejects a missing local Aggregate Node at socket resume before replay', async () => {
  const previous = env.ZEROSPIN_LOCAL_DEVELOPMENT;
  env.ZEROSPIN_LOCAL_DEVELOPMENT = 'true';
  let socket: WebSocket | null = null;
  try {
    const systemRepo = await registerAccount();
    expect((await systemRepo.initialize()).result._tag).toBe('Success');
    const { claims, history, repo } = viewer('acc_reset');
    await initializeActorProjection(repo);
    const observed = observeSocket(
      await history.fetch(viewerRequest(claims, 'node_reset')),
    );
    socket = observed.socket;
    const { frames } = observed;
    await expect.poll(() => frames.at(-1)?.type).toBe('ready');
    socket.send(JSON.stringify({ ...startReplay, nodeId: 'node_reset' }));
    await expect
      .poll(() => frames.at(-1))
      .toEqual({
        type: 'state-required',
        reason: 'node-producer-not-registered',
      });
    expect(frames.filter(frame => frame.type === 'commands')).toEqual([]);
  } finally {
    if (socket?.readyState === WebSocket.OPEN) socket.close();
    if (previous === undefined) delete env.ZEROSPIN_LOCAL_DEVELOPMENT;
    else env.ZEROSPIN_LOCAL_DEVELOPMENT = previous;
  }
});

it('executes a system Aggregate command without enrolling a synchronized view', async () => {
  await registerAccount();
  const aggregateId = 'acc_direct';
  // The isolate can retain Durable Object IDs from earlier scenarios across reset().
  const allocations = async () => ({
    repos: (await listDurableObjectIds(env.AGGREGATE_ACTOR_VERSION_REPO))
      .map(String)
      .sort(),
    chains: (await listDurableObjectIds(env.AGGREGATE_ACTOR_VERSION_CHAIN))
      .map(String)
      .sort(),
    archives: (await listDurableObjectIds(env.AGGREGATE_ACTOR_VERSION_ARCHIVE))
      .map(String)
      .sort(),
  });
  const before = await allocations();
  const source = aggregateChain(aggregateId);
  const { result } = await source.admitDirectCommand({
    command: {
      ...receive,
      aggregateId,
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
    },
  });
  expect(result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  const history = versionChain(aggregateId);
  await expect
    .poll(
      async () =>
        (await history.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        actorName: 'system',
        outcome: { result: { _tag: 'Success' } },
      },
    });
  expect(await runInDurableObject(history, actorCursors)).toEqual([]);
  expect(await allocations()).toEqual(before);
});

it('replays an Aggregate command and keeps the first socket push private from a second identity on the shared view', async () => {
  await registerAccount();
  const { claims, history, repo } = viewer('acc_replay');
  const owner = { ...release, aggregateId: claims.aggregateId };
  const session = { claims, sessionName: 'viewer' };
  await initializeActorProjection(repo);
  const { socket, frames } = observeSocket(
    await history.fetch(viewerRequest(claims, null)),
  );
  const peerClaims = { ...claims, identity: { userId: 'two' } };
  const peer = observeSocket(
    await history.fetch(viewerRequest(peerClaims, null)),
  );
  try {
    await expect.poll(() => frames.at(-1)?.type).toBe('ready');
    const { result } = await runInDurableObject(repo, instance =>
      instance.getSnapshot({ ...owner, ...actor, ...session, nodeId: null }),
    );
    if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
    const { aggregateIndex, dispositionChainHash, resolvedThrough } =
      result.success;
    expect(aggregateIndex).toBe(0);

    const source = aggregateChain('acc_replay');
    const command = { ...receive, aggregateId: owner.aggregateId };
    const admitted = await source.admitDirectCommand({
      command: {
        ...command,
        kind: 'actor',
        actorName: 'system',
        actorVersion: 1,
        origin: 'system',
      },
    });
    if (admitted.result._tag !== 'Success') {
      expect.fail(JSON.stringify(admitted));
    }
    const concurrentId = admitted.result.success.id;
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(
        async () =>
          (await history.getCheckpoint({ aggregateIndex: 1 })).result._tag,
      )
      .toBe('Success');
    expect(frames.map(frame => frame.type)).toEqual(['initializing', 'ready']);
    const nodeId = 'node_replay';
    for (const producer of [nodeId, 'node_peer']) {
      expect(
        (
          await source.registerNode({
            ...actor,
            ...session,
            aggregateVersion: 1,
            claims: producer === nodeId ? claims : peerClaims,
            nodeId: producer,
            create: true,
          })
        ).result,
      ).toEqual({ _tag: 'Success', success: true });
    }
    await expect.poll(() => peer.frames.at(-1)?.type).toBe('ready');
    const resume = {
      type: 'resume',
      aggregateIndex,
      dispositionChainHash,
      outcomeIndex: resolvedThrough,
    };
    peer.socket.send(JSON.stringify({ ...resume, nodeId: 'node_peer' }));
    await expect.poll(() => peer.frames.at(-1)?.type).toBe('replay-complete');
    socket.send(JSON.stringify({ ...resume, nodeId }));
    await expect
      .poll(() => frames.slice(2))
      .toMatchObject([
        {
          type: 'commands',
          commands: [{ id: concurrentId, aggregateIndex: 1 }],
        },
        { type: 'replay-complete', aggregateIndex: 1, outcomeIndex: 0 },
      ]);
    socket.send(
      JSON.stringify({
        type: 'pushAggregateCommand',
        command: {
          ...command,
          ...actor,
          ...session,
          kind: 'actor',
          nodeId,
          sessionId: 'sesn_writer',
          sessionIndex: 1,
          pushIndex: 1,
        },
      }),
    );
    await expect
      .poll(() =>
        frames.find(frame => frame.type === 'aggregateCommandAdmission'),
      )
      .toEqual({
        type: 'aggregateCommandAdmission',
        admission: { _tag: 'Admitted', id: expect.stringMatching(/^cmd_/) },
        pushIndex: 1,
      });
    const assignment = frames.find(
      frame => frame.type === 'aggregateCommandAdmission',
    );
    if (assignment?.admission._tag !== 'Admitted') {
      expect.fail('Expected the assigned command ID');
    }
    const id = assignment.admission.id;
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    const delivered = (messages: typeof frames) =>
      messages
        .flatMap(frame => (frame.type === 'commands' ? frame.commands : []))
        .find(command => command.id === id);
    await expect
      .poll(() => delivered(frames))
      .toMatchObject({ id, aggregateIndex: 2, pushIndex: 1 });
    await expect
      .poll(() => delivered(peer.frames))
      .toMatchObject({ id, aggregateIndex: 2 });
    expect(delivered(peer.frames)).not.toHaveProperty('pushIndex');
    for (const [reader, producer, progress] of [
      [claims, nodeId, 1],
      [peerClaims, 'node_peer', 0],
    ] as const) {
      const snapshot = await runInDurableObject(repo, instance =>
        instance.getSnapshot({
          ...owner,
          ...actor,
          ...session,
          claims: reader,
          nodeId: producer,
        }),
      );
      expect(snapshot.result).toMatchObject({
        _tag: 'Success',
        success: { aggregateIndex: 2, resolvedThrough: progress },
      });
    }
  } finally {
    peer.socket.close();
    socket.close();
  }
});

testAggregateChain(
  'initializes AggregateChain with one progress table and no legacy history tables',
  async () => {
    await registerAccount();
    const source = aggregateChain('acc_handoff');
    expect((await source.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(source, ({ db, schema }, { storage }) => {
      expect(db.select().from(schema.commandProgress).all()).toEqual([
        {
          singleton: 1,
          aggregateName: 'account',
          admittedThroughIndex: 0,
          lastUuidV7: null,
          finalizedThroughIndex: 0,
          compactedThroughIndex: 0,
        },
      ]);
      expect(
        storage.sql
          .exec<{ name: string }>('PRAGMA table_info(commandProgress)')
          .toArray()
          .map(column => column.name),
      ).toEqual([
        'singleton',
        'aggregateName',
        'admittedThroughIndex',
        'lastUuidV7',
        'finalizedThroughIndex',
        'compactedThroughIndex',
      ]);
      expect(
        storage.sql
          .exec<{
            name: string;
          }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('admissionPosition', 'finalizedPosition', 'canonicalHistory')",
          )
          .toArray(),
      ).toEqual([]);
    });
  },
);

it.each([
  [{ aggregateName: 'other' }, 'aggregate-command-owner-mismatch'],
  [{ aggregateId: 'acc_other' }, 'aggregate-command-owner-mismatch'],
  [{ aggregateVersion: 2 }, 'aggregate-original-version-mismatch'],
  [{ aggregateIndex: 0 }, 'aggregate-execution-gap'],
  [{ aggregateIndex: 1.5 }, 'aggregate-execution-gap'],
  [{ contractVersion: 0 }, 'aggregate-original-delivery-invalid'],
  [
    { aggregateIndex: 2, contractVersion: 0 },
    'aggregate-original-delivery-invalid',
  ],
  [
    {
      kind: 'continuation',
      origin: 'external',
      branch: 'onSuccess',
      externalOrigin: { parentCommandId: 'cmd_parent', operationIndex: 0 },
      payload: null,
    },
    'aggregate-original-delivery-invalid',
  ],
] as const)(
  'refuses an original with %j before execution',
  async (changed, code) => {
    await registerAccount();
    const repo = versionRepo('acc_retry');
    expect((await repo.awaitStartup()).result._tag).toBe('Success');
    using subscriber = await repo.finalizeCommandSubscriber;
    const state = () =>
      runInDurableObject(repo, ({ db, schema }) => ({
        head: db.select().from(schema.materializationHead).all(),
        pending: db.select().from(schema.aggregateVersionChainOutbox).all(),
      }));
    const before = await state();
    const command: IAdmittedAggregateCommand = {
      ...receive,
      ...('payload' in changed
        ? changed
        : {
            kind: 'actor' as const,
            actorName: 'system' as const,
            actorVersion: 1,
            origin: 'system' as const,
          }),
      id: 'cmd_retry',
      aggregateId: 'acc_retry',
      aggregateIndex: 1,
      outcome: null,
      ...('payload' in changed ? {} : changed),
    };
    expect((await subscriber.receive([command])).result).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
    expect(await state()).toEqual(before);
  },
);

it('recovers a delivered Aggregate original after a lost acknowledgement without reading it from AggregateChain', async () => {
  await registerAccount();
  const repo = versionRepo('acc_retry');
  using subscriber = await repo.finalizeCommandSubscriber;
  // This subscriber receives the full pending input even if AggregateChain cannot supply it again.
  const command: IAdmittedAggregateCommand = {
    ...receive,
    kind: 'actor',
    actorName: 'system',
    actorVersion: 1,
    origin: 'system',
    id: 'cmd_retry',
    aggregateId: 'acc_retry',
    aggregateIndex: 1,
    outcome: null,
  };
  const { result } = await subscriber.receive([command]);
  if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
  const [evaluated] = result.success;
  if (!evaluated) expect.fail('Expected the evaluated Aggregate command');
  expect(evaluated.outcome.result._tag).toBe('Success');
  expect((await subscriber.receive([command])).result).toEqual(result);
  expect(
    (await subscriber.receive([{ ...command, payload: '{"changed":true}' }]))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-command-identity-mismatch' },
  });
  expect((await subscriber.receive([evaluated])).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-original-delivery-invalid' },
  });
  expect((await subscriber.receive([command])).result).toEqual(result);
});

it('compacts Aggregate commands only after acknowledged VersionChain publication', async () => {
  await registerAccount();
  const archive = versionArchive('acc_handoff', 1);
  const history = versionChain('acc_handoff');
  const avr = versionRepo('acc_handoff');
  expect((await archive.awaitStartup()).result._tag).toBe('Success');
  await runInDurableObject(archive, instance => {
    vi.spyOn(instance.db, 'transaction').mockImplementation(() => {
      throw new Error('Archive unavailable');
    });
  });
  const append = AggregateVersionChain.prototype.appendEvaluatedCommands;
  let publicationFailureCode: string | undefined;
  const dropAvcReply = vi
    .spyOn(AggregateVersionChain.prototype, 'appendEvaluatedCommands')
    .mockImplementation(async function (this: AggregateVersionChain, props) {
      const reply = await append.call(this, props);
      if (this.key.aggregateId !== 'acc_handoff') return reply;
      if (reply.result._tag === 'Success') {
        throw new Error('Lost AVC reply after the published head committed');
      }
      publicationFailureCode ??= reply.result.failure.code;
      return reply;
    });
  const source = aggregateChain('acc_handoff');
  expect((await source.awaitStartup()).result._tag).toBe('Success');
  const rows = async (tableName: string) => {
    const { result }: IRpcEnvelope<IRepoTableData> =
      await source.getRepoTableRows({ tableName });
    if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
    return result.success.rows;
  };
  const pendingPublicationIndices = () =>
    runInDurableObject(avr, ({ db, schema }) =>
      db
        .select()
        .from(schema.aggregateVersionChainOutbox)
        .all()
        .map(row => row.aggregateIndex),
    );
  const delivery = {
    source: { systemId: getInstanceSystemId(), serviceName: 'dispatcher' },
    position: { sourceIndex: 9, operationIndex: 4 },
    command: {
      ...receive,
      aggregateId: 'acc_handoff',
    },
  };
  const first = (await source.admitFromServiceChain(delivery)).result;
  if (first._tag === 'Failure') expect.fail(first.failure.message);
  const id = first.success.id;
  expect(first).toEqual({
    _tag: 'Success',
    success: {
      id,
      acknowledgedSourceIndex: 9,
      acknowledgedOperationIndex: 4,
      destinationIndex: 1,
    },
  });
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  // Finalization can finish before the first attempt reaches the Archive.
  await expect
    .poll(() => publicationFailureCode, { timeout: 4_000 })
    .toBe('aggregate-version-archive-append-failed');
  expect(
    (await history.getEvaluatedCommandPage({ afterIndex: 0 })).result,
  ).toEqual({ _tag: 'Success', success: { rows: [], lastIndex: 0 } });
  expect(await pendingPublicationIndices()).toEqual([1]);
  expect((await rows('commandProgress'))[0]).toMatchObject({
    finalizedThroughIndex: 1,
    compactedThroughIndex: 0,
  });
  await runInDurableObject(archive, instance => {
    vi.mocked(instance.db.transaction).mockRestore();
  });
  // The first scheduled alarm can fire during the failed delivery's cooldown.
  await expect
    .poll(
      async () =>
        (await history.getEvaluatedCommandPage({ afterIndex: 0 })).result,
      { timeout: 4_000 },
    )
    .toMatchObject({ _tag: 'Success', success: { lastIndex: 1 } });
  expect(await pendingPublicationIndices()).toEqual([1]);
  expect((await rows('commandProgress'))[0]).toMatchObject({
    compactedThroughIndex: 0,
  });
  expect((await rows('replaySubscribers'))[0]).toMatchObject({
    aggregateVersion: 1,
    acknowledgedAggregateIndex: 0,
  });
  dropAvcReply.mockRestore();
  await evictDurableObject(history);
  await evictDurableObject(avr);
  await runDurableObjectAlarm(avr);
  await source.onAlarm();
  await expect
    .poll(
      async () => ({
        replay: (await rows('replaySubscribers'))[0],
        progress: await rows('commandProgress'),
        local: await rows('commands'),
      }),
      { timeout: 4_000 },
    )
    .toEqual({
      replay: {
        aggregateVersion: 1,
        initializationThroughIndex: 0,
        pendingBranchFloor: null,
        branchFrom: null,
        rebuildFrom: null,
        acknowledgedAggregateIndex: 1,
      },
      progress: [
        {
          singleton: 1,
          aggregateName: 'account',
          admittedThroughIndex: 1,
          lastUuidV7: id.slice(-36),
          finalizedThroughIndex: 1,
          compactedThroughIndex: 1,
        },
      ],
      local: [],
    });
  expect(await pendingPublicationIndices()).toEqual([]);
  expect(
    (await archive.getEvaluatedCommand({ aggregateIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id, aggregateIndex: 1 },
  });
  await evictDurableObject(source);
  const retained = (await source.getAggregateCommand({ aggregateIndex: 1 }))
    .result;
  expect(retained).toMatchObject({
    _tag: 'Success',
    success: {
      id,
      aggregateIndex: 1,
      outcome: { finalizedAt: expect.any(Date) },
    },
  });
  const progress = await rows('commandProgress');
  const mapping = await rows('recordedCommandCheckpoints');
  expect(mapping).toEqual([
    {
      source: JSON.stringify([getInstanceSystemId(), 'dispatcher']),
      sourceIndex: 9,
      operationIndex: 4,
      destinationIndex: 1,
    },
  ]);
  vi.spyOn(
    AggregateVersionChain.prototype,
    'getEvaluatedCommand',
  ).mockResolvedValueOnce({
    result: { _tag: 'Success', success: null },
    telemetry: emptyTelemetryBatch(),
  });
  expect((await source.admitFromServiceChain(delivery)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-history-missing' },
  });
  expect(await rows('commandProgress')).toEqual(progress);
  expect(await rows('recordedCommandCheckpoints')).toEqual(mapping);
  expect((await source.admitFromServiceChain(delivery)).result).toEqual(first);
  expect(
    (
      await source.admitFromServiceChain({
        ...delivery,
        command: { ...delivery.command, payload: '{ }' },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-recorded-command-conflict' },
  });
  expect(await rows('commandProgress')).toEqual(progress);
  expect(await rows('recordedCommandCheckpoints')).toEqual(mapping);
  expect(
    (await history.getEvaluatedCommandPage({ afterIndex: 0, maxIndex: 1 }))
      .result,
  ).toMatchObject({
    _tag: 'Success',
    success: { lastIndex: 1, rows: [{ id }] },
  });

  await runInDurableObject(archive, instance => {
    vi.spyOn(instance.db, 'transaction').mockImplementation(() => {
      throw new Error('Archive unavailable');
    });
  });
  const sibling = (
    await source.admitFromServiceChain({
      ...delivery,
      position: { ...delivery.position, operationIndex: 8 },
    })
  ).result;
  if (sibling._tag === 'Failure') expect.fail(sibling.failure.message);
  const second = sibling.success.id;
  expect(second > id).toBe(true);
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  using fanout = await source.replayCommandsFanout;
  expect(
    (await fanout.getPage({ afterIndex: 0, maxIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { lastIndex: 2, rows: [{ aggregateIndex: 1, id }] },
  });
  expect(
    (await fanout.getPage({ afterIndex: 1, maxIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { lastIndex: 2, rows: [{ aggregateIndex: 2, id: second }] },
  });
}, 15_000);

const systemInput = {
  ...receive,
  kind: 'actor' as const,
  actorName: 'system' as const,
  actorVersion: 1,
  origin: 'system' as const,
  operations: [],
};

function dispositions(count: number) {
  let previousDispositionChainHash = genesisDispositionChainHash();
  return Array.from({ length: count }, (_, offset) => {
    const aggregateIndex = offset + 1;
    const id =
      `cmd_history_${String(aggregateIndex).padStart(3, '0')}` as const;
    const outcome = {
      result: { _tag: 'Success' as const, success: null },
      finalizedAt: new Date(1000 + aggregateIndex),
    };
    const dispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash,
      aggregateIndex,
      commandId: id,
      outcome,
    });
    previousDispositionChainHash = dispositionChainHash;
    return { id, aggregateIndex, outcome, dispositionChainHash };
  });
}

it.each([{ aggregateId: 'acc_other' }, { aggregateName: 'other' }])(
  'rejects a foreign evaluated command %j before publication',
  async changed => {
    await registerAccount();
    const history = versionChain('acc_archive');
    const archive = versionArchive('acc_archive', 1);
    const commands = dispositions(1).map(row => ({
      ...systemInput,
      ...row,
      aggregateId: 'acc_archive',
      ...changed,
    }));
    const published = await history.appendEvaluatedCommands({ commands });
    expect(published.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-command-owner-mismatch' },
    });
    const stored = await archive.appendEvaluatedCommands({ commands });
    expect(stored.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-version-archive-owner-mismatch' },
    });
    expect(
      (await history.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    ).toEqual({ _tag: 'Success', success: null });
    expect(
      (await archive.getEvaluatedCommand({ aggregateIndex: 1 })).result,
    ).toEqual({ _tag: 'Success', success: null });
  },
);

it('rolls Aggregate Archives over without losing retries, checkpoints, or archived pages after eviction', async () => {
  await registerAccount();
  const history = versionChain('acc_archive');
  const firstArchive = versionArchive('acc_archive', 1);
  const commands = dispositions(3).map(row => ({
    ...systemInput,
    ...row,
    aggregateId: 'acc_archive',
  }));
  // The first Archive committed index 1, but AVC has not received that acknowledgement.
  expect(
    (await firstArchive.appendEvaluatedCommands({ commands: [commands[0]!] }))
      .result._tag,
  ).toBe('Success');
  await runInDurableObject(firstArchive, instance => {
    vi.spyOn(instance.db, 'transaction').mockImplementationOnce(() => {
      throw new Error('Failed query: insert into commands', {
        cause: new Error('database or disk is full: SQLITE_FULL'),
      });
    });
  });
  const secondArchive = versionArchive('acc_archive', 2);
  expect((await secondArchive.awaitStartup()).result._tag).toBe('Success');
  await runInDurableObject(secondArchive, instance => {
    vi.spyOn(instance.db, 'transaction').mockImplementationOnce(() => {
      throw new Error('Successor Archive unavailable');
    });
  });
  expect(
    (await history.appendEvaluatedCommands({ commands })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-version-archive-append-failed' },
  });
  expect(
    (await history.getEvaluatedCommandPage({ afterIndex: 0 })).result,
  ).toEqual({ _tag: 'Success', success: { rows: [], lastIndex: 0 } });
  const unpublished = await runInDurableObject(history, instance =>
    instance.actorVersionChainFanout.getPage({ afterIndex: 0 }),
  );
  expect(unpublished.result).toEqual({
    _tag: 'Success',
    success: { rows: [], lastIndex: 0 },
  });
  const appendArchive =
    AggregateVersionArchive.prototype.appendEvaluatedCommands;
  const dropAvaReply = vi
    .spyOn(AggregateVersionArchive.prototype, 'appendEvaluatedCommands')
    .mockImplementation(async function (this: AggregateVersionArchive, props) {
      const reply = await appendArchive.call(this, props);
      if (
        this.key.firstAggregateIndex === 2 &&
        reply.result._tag === 'Success'
      ) {
        throw new Error('Lost AVA reply after the successor committed');
      }
      return reply;
    });
  expect(
    (await history.appendEvaluatedCommands({ commands })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-archive-transport-failed' },
  });
  expect(
    (await secondArchive.getEvaluatedCommand({ aggregateIndex: 3 })).result,
  ).toMatchObject({ _tag: 'Success', success: { aggregateIndex: 3 } });
  expect(
    (await history.getEvaluatedCommand({ aggregateIndex: 3 })).result,
  ).toEqual({ _tag: 'Success', success: null });
  dropAvaReply.mockRestore();
  await evictDurableObject(history);
  expect(
    (await history.appendEvaluatedCommands({ commands })).result._tag,
  ).toBe('Success');
  expect(
    await runInDurableObject(history, instance =>
      instance.db.select().from(instance.schema.archives).all(),
    ),
  ).toEqual([{ firstAggregateIndex: 1 }, { firstAggregateIndex: 2 }]);
  await evictDurableObject(history);
  expect(
    (await history.getEvaluatedCommand({ aggregateIndex: 2 })).result,
  ).toEqual({ _tag: 'Success', success: commands[1] });
  const page = await runInDurableObject(history, instance =>
    instance.actorVersionChainFanout.getPage({ afterIndex: 1, maxIndex: 3 }),
  );
  expect(page.result).toEqual({
    _tag: 'Success',
    success: { rows: commands.slice(1), lastIndex: 3 },
  });
  expect(
    (await history.appendEvaluatedCommands({ commands })).result._tag,
  ).toBe('Success');
  const changed = { ...commands[0]!, payload: '{"changed":true}' };
  const conflict = await history.appendEvaluatedCommands({
    commands: [changed],
  });
  expect(conflict.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-evaluated-command-mismatch' },
  });
  const gap = await history.appendEvaluatedCommands({
    commands: [{ ...commands[2]!, aggregateIndex: 5 }],
  });
  expect(gap.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-commands-gap' },
  });
  expect(
    (await history.getEvaluatedCommandPage({ afterIndex: 0 })).result,
  ).toEqual({
    _tag: 'Success',
    success: { rows: commands.slice(0, 1), lastIndex: 3 },
  });
});

function actorCursors({ db, schema }: AggregateVersionChain) {
  const table = schema.actorVersionChainFanoutSubscribers;
  return db
    .select()
    .from(table)
    .orderBy(table.actorName, table.identityKey)
    .all();
}

const otherOwners = [
  { systemId: 'another' },
  { aggregateId: 'acc_other' },
  { aggregateName: 'other' },
  { aggregateVersion: 2 },
];
it.each([
  ...otherOwners.map(
    change => [change, 'fanout-subscriber-owner-mismatch'] as const,
  ),
  [{ identity: { organization: 'extra' } }, 'repo-key-encode-failed'],
  [{ actorName: 'unknown' }, 'actor-version-unsupported'],
  [{ actorName: 'system' }, 'actor-version-unsupported'],
  [{ actorVersion: 2 }, 'actor-version-unsupported'],
  [{ currentIndex: 1 }, 'fanout-subscriber-index-invalid'],
  [{ currentIndex: -1 }, 'fanout-subscriber-index-invalid'],
] as const)(
  'rejects Aggregate Actor subscription %j without enrolling a cursor',
  async (changed, code) => {
    await registerAccount();
    const { key } = viewer('acc_source');
    const history = versionChain('acc_source');
    expect((await history.awaitStartup()).result._tag).toBe('Success');
    await runInDurableObject(history, async instance => {
      const { result } = await instance.actorVersionChainFanout.subscribe({
        ...key,
        currentIndex: 0,
        ...changed,
      });
      expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
      expect(actorCursors(instance)).toEqual([]);
    });
  },
);

it('retains independent Aggregate actor cursors and never regresses them on enrollment after eviction', async () => {
  await registerAccount();
  const history = versionChain('acc_source');
  const owner = versionKey('acc_source');
  const commands = dispositions(3).map(row => ({
    ...systemInput,
    ...row,
    aggregateId: owner.aggregateId,
  }));
  const importedActor = {
    actorName: 'viewer',
    identity: { userId: 'one' },
    actorVersion: 1,
    checkpoint: {
      caughtUpThrough: 1,
      dispositionChainHash: commands[0]!.dispositionChainHash,
    },
  };
  const enrolled = await runInDurableObject(
    history,
    async (instance, { storage }) => {
      // Enrollment reports receiver progress; pause pushes to keep this check focused on retained cursors.
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
      expect(
        (await instance.getEvaluatedCommand({ aggregateIndex: 1 })).result,
      ).toEqual({ _tag: 'Success', success: null });
      expect(
        (await instance.enrollActorFromImportedCheckpoint(importedActor)).result
          ._tag,
      ).toBe('Success');
      expect(actorCursors(instance)).toEqual([
        {
          actorName: 'viewer',
          identityKey: '{"userId":"one"}',
          acknowledgedAggregateIndex: 1,
        },
      ]);
      expect(
        (await instance.appendEvaluatedCommands({ commands })).result._tag,
      ).toBe('Success');
      for (const [actorName, currentIndex] of [
        ['viewer', 0],
        ['auditor', 0],
        ['viewer', 2],
      ] as const) {
        const { result } = await instance.actorVersionChainFanout.subscribe({
          ...owner,
          actorName,
          identity: { userId: 'one' },
          actorVersion: 1,
          currentIndex,
        });
        expect(result._tag).toBe('Success');
      }
      await storage.deleteAlarm();
      return actorCursors(instance);
    },
  );
  expect(enrolled).toEqual([
    {
      actorName: 'auditor',
      identityKey: '{"userId":"one"}',
      acknowledgedAggregateIndex: 0,
    },
    {
      actorName: 'viewer',
      identityKey: '{"userId":"one"}',
      acknowledgedAggregateIndex: 2,
    },
  ]);

  await evictDurableObject(history);
  const reconstructed = await runInDurableObject(
    history,
    async (instance, { storage }) => {
      const before = actorCursors(instance);
      expect(
        (await instance.enrollActorFromImportedCheckpoint(importedActor)).result
          ._tag,
      ).toBe('Success');
      const { result } = await instance.actorVersionChainFanout.subscribe({
        ...owner,
        actorName: 'auditor',
        identity: { userId: 'one' },
        actorVersion: 1,
        currentIndex: 3,
      });
      expect(result._tag).toBe('Success');
      await storage.deleteAlarm();
      return { before, after: actorCursors(instance) };
    },
  );
  expect(reconstructed.before).toEqual(enrolled);
  expect(reconstructed.after).toEqual([
    {
      actorName: 'auditor',
      identityKey: '{"userId":"one"}',
      acknowledgedAggregateIndex: 3,
    },
    {
      actorName: 'viewer',
      identityKey: '{"userId":"one"}',
      acknowledgedAggregateIndex: 2,
    },
  ]);
});

const genesis = {
  caughtUpThrough: 0,
  dispositionChainHash: genesisDispositionChainHash(),
};
const emptyDelta = { upserted: [], deleted: [] };
const firstPublication = {
  aggregateIndex: 1,
  dispositionChainHash: 'a'.repeat(64),
  commandName: 'receiveCommand',
  delta: emptyDelta,
};
const denied = {
  _tag: 'ZerospinError',
  code: 'denied',
  message: 'Denied',
  status: null,
  extra: null,
} as const;
const startReplay = {
  type: 'resume',
  aggregateIndex: 0,
  outcomeIndex: 0,
  dispositionChainHash: genesis.dispositionChainHash,
};
function actorArchive(
  key: ReturnType<typeof viewer>['socketKey'],
  firstAggregateIndex: number,
) {
  return env.AGGREGATE_ACTOR_VERSION_ARCHIVE.getByName(
    Effect.runSync(
      aggregateActorVersionArchiveNameUtils.makeName({
        ...key,
        firstAggregateIndex,
      }),
    ),
  );
}

it.each([
  ...otherOwners,
  { actorName: 'auditor' },
  { actorVersion: 2 },
  { projection: { userId: 'two' } },
])(
  'refuses a publication from %j before writing Actor history',
  async changed => {
    await registerAccount();
    const { socketKey: key, history, browserHistory } = viewer('acc_guard');
    const archive = actorArchive(key, 1);
    expect((await history.initializeCheckpoint(genesis)).result._tag).toBe(
      'Success',
    );
    const publication = {
      sourceKey: { ...key, ...changed },
      commands: [
        {
          ...firstPublication,
          id: 'cmd_guard' as const,
          commandResolution: null,
        },
      ],
    };
    const refusal = {
      _tag: 'Failure',
      failure: { code: 'projection-history-source-mismatch' },
    };
    expect(
      (await history.appendExposedCommands(publication)).result,
    ).toMatchObject(refusal);
    expect(
      (await archive.appendExposedCommands(publication)).result,
    ).toMatchObject(refusal);
    expect(
      (await browserHistory.getBrowserCommands({ afterAggregateIndex: 0 }))
        .result,
    ).toMatchObject({ success: { tip: 0, commands: [] } });
    const point: Pick<AggregateActorVersionArchive, 'getExposedCommand'> =
      archive;
    expect(
      (await point.getExposedCommand({ aggregateIndex: 1 })).result,
    ).toEqual({ _tag: 'Success', success: null });
  },
);

it('archives Aggregate Actor public/private pairs and recovers both cursors after rollover and eviction', async () => {
  await registerAccount();
  const {
    socketKey: sourceKey,
    claims: viewerClaims,
    history,
    browserHistory,
    retained,
  } = viewer('acc_actorArchive');
  expect((await history.initializeCheckpoint(genesis)).result._tag).toBe(
    'Success',
  );
  const archive = actorArchive(sourceKey, 1);
  const claims = { ...viewerClaims, claims: { role: 'reader' } };
  const commands = [1, 2, 3].map(aggregateIndex =>
    Schema.decodeUnknownSync(Schema.toType(AggregateExposedPublicationSchema))({
      aggregateIndex,
      dispositionChainHash: String(aggregateIndex).repeat(64),
      id: `cmd_actorArchive_${aggregateIndex}`,
      commandName: 'receiveCommand',
      delta: emptyDelta,
      commandResolution: {
        nodeId: aggregateIndex === 2 ? 'node_foreign' : 'node_actorArchive',
        pushIndex: aggregateIndex === 3 ? 2 : 1,
        sessionName: 'viewer',
        claims: { aggregateId: claims.aggregateId, identity: claims.identity },
        failure: aggregateIndex === 3 ? null : denied,
      },
    }),
  );
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
  const invalid = {
    sourceKey,
    commands: [{ ...commands[0]!, dispositionChainHash: 'bad' }],
  };
  const invalidPublication = {
    _tag: 'Failure',
    failure: { code: 'exposed-command-invalid' },
  };
  expect((await archive.appendExposedCommands(invalid)).result).toMatchObject(
    invalidPublication,
  );
  const first = { sourceKey, commands: commands.slice(0, 1) };
  expect((await archive.appendExposedCommands(first)).result._tag).toBe(
    'Success',
  );
  await runInDurableObject(archive, instance => {
    vi.spyOn(instance.db, 'transaction').mockImplementationOnce(() => {
      throw new Error('Failed query: insert into exposedCommands', {
        cause: new Error('database or disk is full: SQLITE_FULL'),
      });
    });
  });
  expect(
    (await history.appendExposedCommands({ sourceKey, commands })).result._tag,
  ).toBe('Success');
  await evictDurableObject(history);
  const append = AggregateActorVersionArchive.prototype.appendExposedCommands;
  let lost = false;
  const publish = vi
    .spyOn(AggregateActorVersionArchive.prototype, 'appendExposedCommands')
    .mockImplementation(
      async function (this: AggregateActorVersionArchive, props) {
        const reply = await append.call(this, props);
        if (!lost && reply.result._tag === 'Success') {
          lost = true;
          throw new Error('Lost Aggregate Actor Archive reply');
        }
        return reply;
      },
    );
  expect(
    (await history.getCheckpoint({ aggregateIndex: 3 })).result,
  ).toMatchObject({ success: { aggregateIndex: 3 } });
  expect(publish).not.toHaveBeenCalled();

  expect(await runDurableObjectAlarm(history)).toBe(true);
  await expect.poll(() => lost).toBe(true);
  expect(await retained()).toEqual({ archived: 0, public: 3, private: 3 });
  await evictDurableObject(history);
  expect(await runDurableObjectAlarm(history)).toBe(true);
  await expect.poll(retained).toEqual({ archived: 3, public: 0, private: 0 });
  expect(
    await runInDurableObject(history, instance =>
      instance.db.select().from(instance.schema.archives).all(),
    ),
  ).toEqual([{ firstAggregateIndex: 1 }, { firstAggregateIndex: 2 }]);
  await evictDurableObject(history);
  expect((await history.getCheckpoint({ aggregateIndex: 1 })).result).toEqual({
    _tag: 'Success',
    success: {
      aggregateIndex: 1,
      dispositionChainHash: commands[0]!.dispositionChainHash,
    },
  });
  const recovery = {
    nodeId: 'node_actorArchive',
    sessionName: 'viewer',
    ...actor,
    claims,
    throughAggregateIndex: 3,
  };
  const badCursor = { nodeId: 7, throughAggregateIndex: 1 };
  const summary = await Reflect.apply(archive.getResolutionSummary, archive, [
    { ...badCursor, sessionName: recovery.sessionName, claims },
  ]);
  expect(summary.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'node-recovery-checkpoint-invalid' },
  });
  const invalidPage = await Reflect.apply(archive.getPage, archive, [
    badCursor,
  ]);
  expect(invalidPage.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-replay-cursor-invalid' },
  });
  expect((await history.getResolvedThrough(recovery)).result).toEqual({
    _tag: 'Success',
    success: 2,
  });
  expect(
    (
      await history.getResolvedThrough({
        ...recovery,
        claims: { ...viewerClaims, claims: { role: 'writer' } },
      })
    ).result,
  ).toEqual({ _tag: 'Success', success: 2 });
  for (const changed of [
    { actorName: 'auditor' },
    { actorVersion: 2 },
    { claims: { ...claims, identity: { userId: 'two' } } },
    {
      claims: {
        ...claims,
        identity: { ...claims.identity, organizationId: 'other' },
      },
    },
    { claims: { ...claims, aggregateId: 'acc_other' } },
    { sessionName: 'anotherSession' },
  ]) {
    const reply = await history.getResolvedThrough({ ...recovery, ...changed });
    expect(reply.result, JSON.stringify(changed)).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'node-recovery-caller-mismatch' },
    });
  }
  const definition = { name: 'viewer', modelNames: [], ...actor, claims };
  const privateReplay = {
    nodeId: recovery.nodeId,
    afterPushIndex: 0,
    definition,
  };
  const impossible = await browserHistory.getBrowserCommands({
    ...privateReplay,
    afterAggregateIndex: 1,
    throughAggregateIndex: 2,
    afterPushIndex: 2,
  });
  expect(impossible.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'node-recovery-prefix-invalid' },
  });
  const publicPage = (
    await browserHistory.getBrowserCommands({ afterAggregateIndex: 0 })
  ).result;
  if (publicPage._tag !== 'Success') expect.fail(JSON.stringify(publicPage));
  expect(
    publicPage.success.commands.every(command => !('pushIndex' in command)),
  ).toBe(true);
  expect(publicPage).toMatchObject({
    _tag: 'Success',
    success: {
      commands: commands.map(command => ({ id: command.id, failure: null })),
    },
  });
  const merged = await browserHistory.getBrowserCommands({
    ...privateReplay,
    afterAggregateIndex: 0,
  });
  expect(merged.result).toMatchObject({
    _tag: 'Success',
    success: {
      commands: [
        { id: commands[0]!.id, pushIndex: 1, failure: { code: 'denied' } },
        { id: commands[1]!.id, failure: null },
        { id: commands[2]!.id, pushIndex: 2, failure: null },
      ],
    },
  });
  const page = await browserHistory.getBrowserCommands({
    ...privateReplay,
    afterAggregateIndex: 3,
  });
  expect(page.result).toMatchObject({
    _tag: 'Success',
    success: {
      pushThrough: 2,
      tip: 3,
      commands: [
        { id: commands[0]!.id, failure: { code: 'denied' } },
        { id: commands[2]!.id, failure: null },
      ],
    },
  });
  for (const [afterAggregateIndex, throughAggregateIndex] of [
    [0, 1],
    [1, 3],
  ] as const) {
    const range: Pick<AggregateActorVersionArchive, 'getPage'> = actorArchive(
      sourceKey,
      afterAggregateIndex + 1,
    );
    const stored = await range.getPage({
      afterAggregateIndex,
      throughAggregateIndex,
    });
    expect(stored.result).toEqual({
      _tag: 'Success',
      success: {
        commands: commands.slice(afterAggregateIndex, throughAggregateIndex),
        scannedThrough: throughAggregateIndex,
      },
    });
  }
  const covered = { ...commands[0]!, commandResolution: null };
  const conflict = await archive.appendExposedCommands({
    sourceKey,
    commands: [covered],
  });
  expect(conflict.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'exposed-command-conflict' },
  });
  const readArchive = vi
    .spyOn(AggregateActorVersionArchive.prototype, 'getExposedCommand')
    .mockRejectedValue(new Error('Old Archive unavailable'));
  try {
    const retry = await history.appendExposedCommands({ sourceKey, commands });
    expect(retry.result._tag).toBe('Success');
    const foreignRetry = await history.appendExposedCommands({
      ...first,
      sourceKey: { ...sourceKey, actorVersion: 2 },
    });
    expect(foreignRetry.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'projection-history-source-mismatch' },
    });
    const changed = await history.appendExposedCommands({
      sourceKey,
      commands: [{ ...covered, id: 'cmd_changedCovered' }],
    });
    expect(changed.result._tag).toBe('Success');
    const gap = await history.appendExposedCommands({
      sourceKey,
      commands: [{ ...commands[2]!, aggregateIndex: 5 }],
    });
    expect(gap.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'exposed-command-index-gap' },
    });
    expect((await history.appendExposedCommands(invalid)).result).toMatchObject(
      invalidPublication,
    );
    const afterArchive = { afterAggregateIndex: 3 };
    expect(
      (await browserHistory.getBrowserCommands(afterArchive)).result,
    ).toMatchObject({ success: { tip: 3, commands: [] } });
    const next = {
      ...commands[2]!,
      aggregateIndex: 4,
      id: 'cmd_actorArchive_4' as const,
      commandResolution: null,
    };
    const appended = await history.appendExposedCommands({
      sourceKey,
      commands: [covered, next],
    });
    expect(appended.result._tag).toBe('Success');
    expect(readArchive).not.toHaveBeenCalled();
    expect(
      (await browserHistory.getBrowserCommands(afterArchive)).result,
    ).toMatchObject({
      success: { tip: 4, commands: [{ id: next.id, aggregateIndex: 4 }] },
    });
  } finally {
    readArchive.mockRestore();
  }
  const archivePoint: Pick<AggregateActorVersionArchive, 'getExposedCommand'> =
    archive;
  expect(
    (await archivePoint.getExposedCommand({ aggregateIndex: 1 })).result,
  ).toEqual({ _tag: 'Success', success: commands[0] });
});

it('bounds Aggregate Actor unarchived backlog while accepting exact retries at capacity', async () => {
  await registerAccount();
  const {
    socketKey: sourceKey,
    claims,
    history,
    browserHistory,
  } = viewer('acc_actorBacklog');
  const checkpoint = {
    caughtUpThrough: 246,
    dispositionChainHash: 'b'.repeat(64),
  };
  expect((await history.initializeCheckpoint(checkpoint)).result._tag).toBe(
    'Success',
  );
  const first = checkpoint.caughtUpThrough;
  const tip = first + 64;
  expect(
    (await history.getCheckpoint({ aggregateIndex: first - 1 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'projection-history-checkpoint-invalid' },
  });
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
  const commands = Array.from({ length: 65 }, (_, offset) =>
    Schema.decodeUnknownSync(Schema.toType(AggregateExposedPublicationSchema))({
      aggregateIndex: checkpoint.caughtUpThrough + offset + 1,
      dispositionChainHash: 'a'.repeat(64),
      id: `cmd_actorBacklog_${offset + 1}`,
      commandName: 'receiveCommand',
      delta: emptyDelta,
      commandResolution: null,
    }),
  );
  expect(
    (await history.appendExposedCommands({ sourceKey, commands })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'exposed-command-batch-too-large' },
  });
  const fullPage = { sourceKey, commands: commands.slice(0, 64) };
  expect((await history.appendExposedCommands(fullPage)).result._tag).toBe(
    'Success',
  );
  expect((await history.appendExposedCommands(fullPage)).result._tag).toBe(
    'Success',
  );
  const overflow = await history.appendExposedCommands({
    sourceKey,
    commands: commands.slice(64),
  });
  expect(overflow.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'exposed-command-archive-backlog-full' },
  });
  expect(
    (await history.getCheckpoint({ aggregateIndex: tip })).result._tag,
  ).toBe('Success');
  expect((await history.initializeCheckpoint(checkpoint)).result._tag).toBe(
    'Success',
  );
  for (const changed of [
    { caughtUpThrough: first + 1 },
    { dispositionChainHash: 'a'.repeat(64) },
  ]) {
    const reply = await history.initializeCheckpoint({
      ...checkpoint,
      ...changed,
    });
    expect(reply.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'actor-initial-checkpoint-conflict' },
    });
  }
  expect(
    (await history.getCheckpoint({ aggregateIndex: first })).result,
  ).toEqual({
    _tag: 'Success',
    success: {
      aggregateIndex: first,
      dispositionChainHash: checkpoint.dispositionChainHash,
    },
  });
  await runInDurableObject(history, ({ db, schema }) =>
    db
      .delete(schema.exposedCommands)
      .where(eq(schema.exposedCommands.aggregateIndex, tip))
      .run(),
  );
  for (const [afterAggregateIndex, code] of [
    [first - 1, 'session-replay-cursor-invalid'],
    [tip - 1, 'projection-history-command-missing'],
  ] as const) {
    const page = await browserHistory.getBrowserCommands({
      afterAggregateIndex,
    });
    expect(page.result).toMatchObject({ _tag: 'Failure', failure: { code } });
  }
  const privateOnly = await browserHistory.getBrowserCommands({
    afterAggregateIndex: tip,
    nodeId: 'node_unknown',
    afterPushIndex: 0,
    definition: { name: 'viewer', modelNames: [], ...actor, claims },
  });
  expect(privateOnly.result).toMatchObject({
    _tag: 'Success',
    success: { commands: [], pushThrough: 0, tip },
  });
});

it('withholds Aggregate private replay when retained capabilities disappear during an Archive read', async () => {
  await registerAccount();
  const {
    socketKey: sourceKey,
    claims,
    history,
    repo,
    retained,
  } = viewer('acc_actorPrivacy');
  await initializeActorProjection(repo);
  const nodeId = 'node_actorPrivacy';
  const source = aggregateChain(sourceKey.aggregateId);
  expect(
    (
      await source.registerNode({
        ...actor,
        sessionName: 'viewer',
        aggregateVersion: 1,
        nodeId,
        claims,
        create: true,
      })
    ).result,
  ).toEqual({ _tag: 'Success', success: true });
  const commandResolution = {
    nodeId,
    pushIndex: 1,
    sessionName: 'viewer',
    claims: { aggregateId: claims.aggregateId, identity: claims.identity },
    failure: denied,
  };
  const publication = await history.appendExposedCommands({
    sourceKey,
    commands: [
      { ...firstPublication, id: 'cmd_actorPrivacy', commandResolution },
    ],
  });
  expect(publication.result._tag).toBe('Success');
  await runDurableObjectAlarm(history);
  await expect.poll(retained).toEqual({ archived: 1, public: 0, private: 0 });
  const { socket: observer, frames } = observeSocket(
    await history.fetch(viewerRequest(claims, nodeId)),
  );
  await expect.poll(() => frames.at(-1)?.type).toBe('ready');
  frames.length = 0;
  let entered = false;
  const resume = Promise.withResolvers<void>();
  const readPage = AggregateActorVersionArchive.prototype.getPage;
  vi.spyOn(
    AggregateActorVersionArchive.prototype,
    'getPage',
  ).mockImplementation(
    async function (this: AggregateActorVersionArchive, props) {
      entered = true;
      await resume.promise;
      return readPage.call(this, props);
    },
  );
  const messages = vi.spyOn(AggregateActorVersionChain.prototype, 'onMessage');
  try {
    observer.send(JSON.stringify({ ...startReplay, nodeId }));
    await expect.poll(() => entered).toBe(true);
    await runInDurableObject(history, instance => {
      const connection = [...instance.getConnections()][0];
      if (connection === undefined) {
        expect.fail('Expected the replaying Actor connection');
      }
      // Keep the socket and attachment live: SQL authority must independently gate disclosure.
      instance.db.delete(instance.schema.connectionLocks).run();
      expect(
        instance.db.select().from(instance.schema.connectionLocks).all(),
      ).toEqual([]);
    });
    resume.resolve();
    await expect
      .poll(() => messages.mock.settledResults[0]?.type)
      .toBe('fulfilled');
    expect(frames).toEqual([]);
  } finally {
    resume.resolve();
    observer.close();
    await expect
      .poll(() =>
        runInDurableObject(
          history,
          instance => [...instance.getConnections()].length,
        ),
      )
      .toBe(0);
  }
});

it.each(otherOwners)(
  'refuses the Actor projection subscriber for source %j',
  async changed => {
    await registerAccount();
    const { key, repo, projection } = viewer('acc_source');
    await initializeActorProjection(repo);
    const before = await projection();
    await runInDurableObject(repo, instance => {
      expect(() =>
        instance.actorVersionChainFanoutSubscriber({ ...key, ...changed }),
      ).toThrow(
        'Aggregate source does not match the bound aggregate projection',
      );
    });
    expect(await projection()).toEqual(before);
  },
);

const ownerMismatch = 'projection-state-owner-mismatch';
const identityMismatch = 'projection-state-identity-mismatch';
it.each([
  [{ aggregateName: 'other' }, ownerMismatch],
  [{ aggregateId: 'acc_other' }, ownerMismatch],
  [{ actorName: 'auditor' }, ownerMismatch],
  [{ actorVersion: 2 }, ownerMismatch],
  [{ claims: { aggregateId: 'acc_other', userId: 'one' } }, identityMismatch],
  [
    {
      claims: {
        aggregateId: 'acc_snapshot',
        identity: { userId: 'two' },
        projection: {},
      },
    },
    identityMismatch,
  ],
] as const)('withholds the Actor snapshot for %j', async (changed, code) => {
  await registerAccount();
  const { repo, snapshotRequest } = viewer('acc_snapshot');
  const snapshots: Pick<AggregateActorVersionRepo, 'getSnapshot'> = repo;
  await initializeActorProjection(repo);
  const { result } = await snapshots.getSnapshot({
    ...snapshotRequest,
    ...changed,
  });
  expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
  expect(result).not.toHaveProperty('success');
});

it.each([
  [{ aggregateId: 'acc_other' }, 'projection-command-invalid'],
  [{ aggregateName: 'other' }, 'projection-command-invalid'],
  [{ aggregateIndex: 3 }, 'projection-result-index-gap'],
  [
    { dispositionChainHash: 'f'.repeat(64) },
    'projection-disposition-chain-hash-mismatch',
  ],
] as const)(
  'rolls back the entire projection page for an invalid second row %j',
  async (changed, code) => {
    await registerAccount();
    const { key, repo, projection } = viewer('acc_page');
    await initializeActorProjection(repo);
    const before = await projection();
    using subscriber = await repo.actorVersionChainFanoutSubscriber(key);
    const rows = dispositions(2).map(row => ({
      ...systemInput,
      ...row,
      aggregateId: key.aggregateId,
    }));
    const { result } = await subscriber.receive({
      rows: [rows[0]!, { ...rows[1]!, ...changed }],
      lastIndex: 3,
    });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(await projection()).toEqual(before);
  },
);

it('keeps both identities current with equal selections and no sockets', async () => {
  await registerAccount();
  const aggregateId = 'acc_equal';
  const alice = viewer(aggregateId);
  const bob = viewer(aggregateId, 'two');
  const chain = (key: typeof alice.key) =>
    Effect.runSync(getAggregateActorChain({ key }));
  expect(alice.repo.id.equals(viewer(aggregateId).repo.id)).toBe(true);
  expect(alice.repo.id.equals(bob.repo.id)).toBe(false);
  expect(chain(alice.key).id.equals(chain(bob.key).id)).toBe(false);
  const owner = versionRepo(aggregateId);
  await runInDurableObject(owner, instance => {
    vi.spyOn(instance, 'checkSessionAccess');
  });
  for (const { repo } of [alice, bob]) await initializeActorProjection(repo);
  const commands = dispositions(2).map(row => ({
    ...systemInput,
    ...row,
    aggregateId,
  }));
  expect(
    (await versionChain(aggregateId).appendEvaluatedCommands({ commands }))
      .result._tag,
  ).toBe('Success');
  for (const { key, projection } of [alice, bob]) {
    await expect.poll(projection).toEqual({ head: 2, pending: 0 });
    expect(
      (await chain(key).getCheckpoint({ sourceKey: key, index: 2 })).result,
    ).toMatchObject({
      success: {
        ownerIndex: 2,
        dispositionChainHash: commands[1]!.dispositionChainHash,
      },
    });
  }
  await runInDurableObject(owner, instance => {
    expect(instance.checkSessionAccess).not.toHaveBeenCalled();
  });
});

it('bounds real Actor projection publications, including empty deltas, and drains a full queue before cold catch-up', async () => {
  await registerAccount();
  const { key, claims, repo, snapshotRequest, projection } =
    viewer('acc_actorPending');
  const source = versionChain(key.aggregateId);
  const snapshots: Pick<AggregateActorVersionRepo, 'getSnapshot'> = repo;
  await initializeActorProjection(repo);
  const origins = [
    { ...actor, claims },
    { ...actor, claims, actorName: 'auditor' },
    { ...actor, claims, actorVersion: 2 },
    { ...actor, claims: { ...claims, identity: { userId: 'two' } } },
    { ...actor, claims: { ...claims, aggregateId: 'acc_other' } },
  ];
  const commands = dispositions(65).map((row, index) => {
    const position = { ...row, aggregateId: key.aggregateId };
    const origin = origins[index];
    if (!origin) return { ...systemInput, ...position };
    return {
      ...receive,
      ...position,
      ...origin,
      kind: 'actor' as const,
      origin: 'session' as const,
      nodeId: index === 3 ? 'node_other' : 'node_pending',
      sessionName: 'viewer',
      sessionId: `sesn_history_${index}` as const,
      sessionIndex: 1,
      pushIndex: 1,
      operations: [],
    };
  });
  const { exposedCommandOutbox } = aggregateProjectionDbConfig.schema;
  const other = Effect.runSync(
    aggregateActorChainNameUtils.makeName({
      ...key,
      identity: { userId: 'other' },
    }),
  );
  const getByName = env.AGGREGATE_ACTOR_CHAIN.getByName.bind(
    env.AGGREGATE_ACTOR_CHAIN,
  );
  const publication = vi
    .spyOn(env.AGGREGATE_ACTOR_CHAIN, 'getByName')
    .mockImplementation(() => getByName(other));
  const subscriber = await repo.actorVersionChainFanoutSubscriber(key);
  const oversized = await subscriber.receive({ rows: commands, lastIndex: 65 });
  expect(oversized.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'projection-publication-batch-too-large' },
  });
  expect(await projection()).toEqual({ head: 0, pending: 0 });
  const fullPage = commands.slice(0, 64);
  expect(
    (await source.appendEvaluatedCommands({ commands: fullPage })).result._tag,
  ).toBe('Success');
  await expect.poll(projection).toEqual({ head: 64, pending: 64 });
  expect((await snapshots.getSnapshot(snapshotRequest)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'projection-history-publication-failed' },
  });
  const outbox = aggregateProjectionDbConfig.tables.exposedCommandOutbox;
  const pending = await runInDurableObject(repo, ({ db }) =>
    db
      .select()
      .from(exposedCommandOutbox)
      .orderBy(exposedCommandOutbox.aggregateIndex)
      .all()
      .map(row => Effect.runSync(outbox.decodeRow(row))),
  );
  expect(pending.map(row => row.delta)).toEqual(Array(64).fill(emptyDelta));
  expect(
    pending.flatMap(row => (row.commandResolution ? [row.aggregateIndex] : [])),
  ).toEqual([1]);
  expect(pending[0]?.commandResolution).toEqual({
    nodeId: 'node_pending',
    sessionName: 'viewer',
    pushIndex: 1,
    claims: { identity: claims.identity, aggregateId: claims.aggregateId },
    failure: null,
  });
  const tail = commands.slice(64);
  const overflow = await subscriber.receive({ rows: tail, lastIndex: 65 });
  expect(overflow.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'projection-publication-backlog-full' },
  });
  const retry = await subscriber.receive({ rows: fullPage, lastIndex: 64 });
  expect(retry.result._tag).toBe('Success');
  expect(await projection()).toEqual({ head: 64, pending: 64 });
  subscriber[Symbol.dispose]();
  await runDurableObjectAlarm(source);
  expect(
    (await source.appendEvaluatedCommands({ commands: tail })).result._tag,
  ).toBe('Success');
  await evictDurableObject(repo);
  publication.mockRestore();
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  await expect.poll(projection).toEqual({ head: 65, pending: 0 });
  expect((await snapshots.getSnapshot(snapshotRequest)).result).toMatchObject({
    success: { aggregateIndex: 65, resolvedThrough: 0 },
  });
  const snapshot = await snapshots.getSnapshot({
    ...snapshotRequest,
    nodeId: 'node_pending',
  });
  expect(snapshot.result).toMatchObject({
    _tag: 'Success',
    success: {
      aggregateIndex: 65,
      dispositionChainHash: commands[64]!.dispositionChainHash,
      resources: [],
      resolvedThrough: 1,
    },
  });
});

it('keeps cold Actor history available under the actual retired System while refusing retained and new socket disclosure', async () => {
  const systemRepo = await registerAccount();
  const {
    socketKey: key,
    claims,
    history,
    repo,
    browserHistory,
    retained: historyRows,
  } = viewer('acc_actorRetired');
  await initializeActorProjection(repo);
  const nodeId = 'node_actorRetired';
  const commandResolution = {
    nodeId,
    pushIndex: 1,
    sessionName: 'viewer',
    claims: { aggregateId: claims.aggregateId, identity: claims.identity },
    failure: null,
  };
  const publication = {
    ...firstPublication,
    id: 'cmd_actorRetired' as const,
    commandResolution,
  };
  const archive = vi
    .spyOn(AggregateActorVersionArchive.prototype, 'appendExposedCommands')
    .mockRejectedValue(new Error('Archive temporarily unavailable'));
  const appended = await history.appendExposedCommands({
    sourceKey: key,
    commands: [publication],
  });
  expect(appended.result._tag).toBe('Success');
  const retained = observeSocket(
    await history.fetch(
      viewerRequest(claims, nodeId, '?_pk=retired_hibernated'),
    ),
  );
  await expect.poll(() => retained.frames.at(-1)?.type).toBe('ready');
  const retiredSystem = makeSystem({
    name: system.name,
    aggregates: {},
    services: {},
  });
  const spec = makeSystemSpec({ system: retiredSystem });
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  const original = requireAuthoredWorkerConfig();
  const originalHash = getAuthoredSystemSpecHash(original.system);
  const retired = makeConfig({ system: retiredSystem });
  configureAuthoredWorker(retired, spec.hash);
  archive.mockRestore();
  try {
    await evictDurableObject(history);
    expect(
      (await history.getCheckpoint({ aggregateIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        aggregateIndex: 1,
        dispositionChainHash: publication.dispositionChainHash,
      },
    });
    await runDurableObjectAlarm(history);
    await expect
      .poll(historyRows)
      .toEqual({ archived: 1, public: 0, private: 0 });
    expect(
      (await browserHistory.getBrowserCommands({ afterAggregateIndex: 0 }))
        .result,
    ).toMatchObject({
      _tag: 'Success',
      success: { commands: [{ id: publication.id }] },
    });
    const recovery = await history.getResolvedThrough({
      nodeId,
      ...actor,
      sessionName: 'viewer',
      claims,
      throughAggregateIndex: 1,
    });
    expect(recovery.result).toEqual({ _tag: 'Success', success: 1 });
    const resume = { ...startReplay, nodeId };
    retained.socket.send(JSON.stringify(resume));
    await expect.poll(retained.closed).toBe(4003);
    const fresh = observeSocket(
      await history.fetch(viewerRequest(claims, nodeId, '?_pk=retired_new')),
    );
    fresh.socket.send(JSON.stringify(resume));
    await expect.poll(fresh.closed).toBe(4003);
    expect(
      [...retained.frames, ...fresh.frames].filter(
        frame => frame.type === 'commands',
      ),
    ).toEqual([]);
    fresh.socket.close();
  } finally {
    configureAuthoredWorker(original, originalHash);
    retained.socket.close();
    await retired.managedRuntime.dispose();
  }
});
