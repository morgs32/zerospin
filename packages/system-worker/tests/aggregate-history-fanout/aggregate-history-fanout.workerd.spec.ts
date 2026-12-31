import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData } from '@zerospin/core/system/types';
import { emptyTelemetryBatch, type IRpcEnvelope } from '@zerospin/logger';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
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

import { AggregateActorChain } from '../../src/AggregateActorChain/AggregateActorChain.ts';
import { aggregateActorChainNameUtils } from '../../src/AggregateActorChain/aggregateActorChainName.ts';
import { getAggregateActorChain } from '../../src/AggregateActorChain/getAggregateActorChain.ts';
import { AggregateActorExposedArchive } from '../../src/AggregateActorExposedArchive/AggregateActorExposedArchive.ts';
import { getAggregateActorExposedArchive } from '../../src/AggregateActorExposedArchive/getAggregateActorExposedArchive.ts';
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
import { AggregateVersionArchive } from '../../src/AggregateVersionArchive/AggregateVersionArchive.ts';
import { aggregateVersionArchiveNameUtils } from '../../src/AggregateVersionArchive/aggregateVersionArchiveName.ts';
import { AggregateVersionChain } from '../../src/AggregateVersionChain/AggregateVersionChain.ts';
import { aggregateVersionChainNameUtils } from '../../src/AggregateVersionChain/aggregateVersionChainName.ts';
import { resolveAggregatePushes } from '../../src/AggregateVersionChain/resolveAggregatePushes.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import { getAggregateActorVersionRepo } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import {
  configureServingSystemSpec,
  listPinnedOwnerReleases,
  readExecutingSystemSpec,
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
  models: declaration.exposedModels,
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

function viewerIdentity(aggregateId: string, userId = 'one') {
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
  return {
    key,
    claims,
    actorChain: Effect.runSync(getAggregateActorChain({ key })),
  };
}

function viewer(aggregateId: string, userId = 'one') {
  const { key, claims, actorChain } = viewerIdentity(aggregateId, userId);
  const repoName = Effect.runSync(
    aggregateActorVersionRepoNameUtils.makeName(key),
  );
  const repo = env.AGGREGATE_ACTOR_VERSION_REPO.getByName(repoName);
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
  return {
    key,
    claims,
    repoName,
    actorChain,
    repo,
    snapshotRequest,
    projection,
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
      'x-zerospin-admission': JSON.stringify({
        kind: 'aggregateActor',
        ...release,
        aggregateId: claims.aggregateId,
        nodeId,
        claims,
        aggregateSessionLock,
      }),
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

testAggregateChain(
  'blocks retirement through a cached Aggregate session snapshot and retains its published history after retirement',
  async () => {
    const catalog = await registerAccount();
    const { key, actorChain: history } = viewerIdentity('acc_retireSnapshot');
    const repoName = Effect.runSync(
      aggregateActorVersionRepoNameUtils.makeName(key),
    );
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
    await initializeRemoteProjection(key);
    const source = aggregateChain(key.aggregateId);
    const admitted = await source.admitFromServiceChain({
      source: { systemId: key.systemId, serviceName: 'dispatcher' },
      position: { sourceIndex: 1, operationIndex: 0 },
      command: { ...receive, aggregateId: key.aggregateId },
    });
    if (admitted.result._tag === 'Failure') {
      expect.fail(admitted.result.failure.message);
    }
    if ('_tag' in admitted.result.success) {
      expect.fail(admitted.result.success.diagnostic);
    }
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(
        async () =>
          (await history.getCheckpoint({ sourceKey: key, index: 1 })).result
            ._tag,
      )
      .toBe('Success');

    expect(
      (
        await session.getBrowserCommands({
          args: [{ aggregateVersion: 1, afterAggregateIndex: 0 }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({
      success: { tip: 1, commands: [{ id: admitted.result.success.id }] },
    });
    const resume = Promise.withResolvers<void>();
    const getCheckpoint = AggregateActorChain.prototype.getCheckpoint;
    const checkpoint = vi
      .spyOn(AggregateActorChain.prototype, 'getCheckpoint')
      .mockImplementation(async function (this: AggregateActorChain, props) {
        await resume.promise;
        return getCheckpoint.call(this, props);
      });
    const snapshot = session.getSnapshot({
      args: [{ nodeId: 'node_retirement' }],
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
              durableObjectId: expect.any(String),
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
    const browserHistory: Pick<AggregateActorChain, 'readBrowserPage'> =
      history;
    expect(
      (
        await browserHistory.readBrowserPage({
          sourceKey: key,
          afterIndex: 0,
          modelNames: [],
        })
      ).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        ownerIndex: 1,
        commands: [{ id: admitted.result.success.id }],
      },
    });
  },
);

it('rejects a missing local Aggregate Node at socket resume before replay', async () => {
  const previous = env.ZEROSPIN_LOCAL_DEVELOPMENT;
  env.ZEROSPIN_LOCAL_DEVELOPMENT = 'true';
  let socket: WebSocket | null = null;
  try {
    const systemRepo = await registerAccount();
    expect((await systemRepo.initialize()).result._tag).toBe('Success');
    const { claims, actorChain: history, repo } = viewer('acc_reset');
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
  });
  const before = await allocations();
  const source = aggregateChain(aggregateId);
  const { result } = await source.admitDirectCommand({
    command: {
      ...receive,
      aggregateId,
      origin: 'direct',
    },
  });
  expect(result._tag).toBe('Success');
  expect((await source.executeCommandsThrough(1)).result._tag).toBe('Success');
  const history = versionChain(aggregateId);
  const evaluated = await vi.waitUntil(async () => {
    const { result } = await history.getEvaluatedCommand({ aggregateIndex: 1 });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    return result.success;
  });
  expect(evaluated).toMatchObject({
    origin: 'direct',
    outcome: { _tag: 'Success' },
  });
  expect(evaluated).not.toHaveProperty('actorName');
  expect(evaluated).not.toHaveProperty('actorVersion');
  expect(evaluated).not.toHaveProperty('claims');
  expect(await runInDurableObject(history, actorCursors)).toEqual([]);
  expect(await allocations()).toEqual(before);
});

it('replays an Aggregate command and keeps the first socket push private from a second identity with the same selection', async () => {
  await registerAccount();
  const { key, claims, actorChain: history, repo } = viewer('acc_replay');
  const other = viewer('acc_replay', 'two');
  await initializeActorProjection(other.repo);
  const owner = { ...release, aggregateId: claims.aggregateId };
  const session = { claims, sessionName: 'viewer' };
  await initializeActorProjection(repo);
  const { socket, frames } = observeSocket(
    await history.fetch(viewerRequest(claims, null)),
  );
  const peerClaims = other.claims;
  const peer = observeSocket(
    await other.actorChain.fetch(viewerRequest(peerClaims, null)),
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
        origin: 'direct',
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
          (await history.getCheckpoint({ sourceKey: key, index: 1 })).result
            ._tag,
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
    for (const reader of [socket, peer.socket]) {
      reader.send(
        JSON.stringify({ type: 'subscribeHistory', afterActorCommandIndex: 0 }),
      );
    }
    socket.send(
      JSON.stringify({
        type: 'pushAggregateCommand',
        command: {
          ...command,
          ...actor,
          ...session,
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
    await expect
      .poll(() => frames.filter(frame => frame.type === 'historyCommand'), {
        timeout: 5000,
      })
      .toMatchObject([
        {
          command: {
            actorCommandIndex: 1,
            id,
            sessionId: 'sesn_writer',
            sessionIndex: 1,
          },
        },
      ]);
    expect(
      peer.frames.filter(frame => frame.type === 'historyCommand'),
    ).toEqual([]);
    for (const [reader, producer, progress] of [
      [claims, nodeId, 1],
      [peerClaims, 'node_peer', 0],
    ] as const) {
      const snapshot = await runInDurableObject(
        reader === claims ? repo : other.repo,
        instance =>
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
  [{ actorVersion: 1 }, 'aggregate-original-delivery-invalid'],
  [
    { aggregateIndex: 2, contractVersion: 0 },
    'aggregate-original-delivery-invalid',
  ],
  [
    {
      origin: 'continuation',
      aggregateIndex: 2,
      sourceIndex: 1,
      operationIndex: 0,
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
    const command = {
      ...receive,
      origin: 'direct',
      id: 'cmd_retry',
      aggregateId: 'acc_retry',
      aggregateIndex: 1,
      outcome: null,
      ...changed,
    };
    // This fixture supplies malformed input to the subscriber's wire decoder.
    const reply = await Reflect.apply(subscriber.receive, subscriber, [
      [command],
    ]);
    expect(reply.result).toMatchObject({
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
    origin: 'direct',
    id: 'cmd_retry',
    aggregateId: 'acc_retry',
    aggregateIndex: 1,
    outcome: null,
  };
  const { result } = await subscriber.receive([command]);
  if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
  const [evaluated] = result.success;
  if (!evaluated) expect.fail('Expected the evaluated Aggregate command');
  expect(evaluated.outcome._tag).toBe('Success');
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

/**
 * 1. Finalize an Aggregate command while the Archive refuses publication.
 * 2. Evict the VersionRepo and recover the original without replay.
 * 3. Reject conflicting input and a position with no committed output.
 */
it('recovers the committed Aggregate command after eviction while its Archive is unavailable', async () => {
  await registerAccount();
  const aggregateId = 'acc_recovery';
  const source = aggregateChain(aggregateId);
  const repo = versionRepo(aggregateId);

  // 1 — The Archive fails before it can acknowledge the pending publication.
  let publicationAttempted = false;
  vi.spyOn(
    AggregateVersionArchive.prototype,
    'appendEvaluatedCommands',
  ).mockImplementation(async () => {
    publicationAttempted = true;
    throw new Error('Archive unavailable');
  });
  const admission = await source.admitFromServiceChain({
    source: { systemId: getInstanceSystemId(), serviceName: 'dispatcher' },
    position: { sourceIndex: 1, operationIndex: 0 },
    command: { ...receive, aggregateId },
  });
  expect(admission.result._tag).toBe('Success');
  const position = { aggregateIndex: 1 };
  const committed = (await source.executeCommand(position)).result;
  expect(committed).toMatchObject({
    _tag: 'Success',
    success: { aggregateId, outcome: { _tag: 'Success' } },
  });
  await expect.poll(() => publicationAttempted, { timeout: 4_000 }).toBe(true);
  const { result } = await source.getAggregateCommand(position);
  if (result._tag === 'Failure' || !result.success) {
    expect.fail('Expected the finalized Aggregate command');
  }
  // 2 — Startup would pull the unpublished position and wait for the Archive.
  await evictDurableObject(repo);
  const startup = vi.spyOn(AggregateVersionRepo.prototype, 'onRepoStartup');
  expect((await source.executeCommand(position)).result).toEqual(committed);
  expect(startup).not.toHaveBeenCalled();

  const snapshot = async () => {
    const catalog = await env.SYSTEM_REPO.getByName('system').getRepoTableRows({
      tableName: 'repos',
    });
    if (catalog.result._tag === 'Failure') {
      expect.fail(catalog.result.failure.message);
    }
    return {
      catalog: catalog.result.success,
      state: await runInDurableObject(repo, ({ db, schema }) => ({
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.aggregateVersionChainOutbox).all(),
      })),
    };
  };
  const retained = await snapshot();
  expect(retained.state.outbox).toHaveLength(1);
  // 3 — A matching position alone cannot prove command identity.
  expect(
    (
      await repo.readEvaluatedCommand({
        ...position,
        command: { ...result.success, id: 'cmd_other' },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-command-identity-mismatch' },
  });
  expect(startup).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(retained);
  expect(
    (await repo.readEvaluatedCommand({ aggregateIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-committed-result-missing' },
  });
  expect(startup).not.toHaveBeenCalled();
  expect(await snapshot()).toEqual(retained);
});

async function checkColdRefusal(code: string) {
  const catalog = env.SYSTEM_REPO.getByName('system');
  const repo = versionRepo('acc_layout');
  const tables = () =>
    runInDurableObject(repo, (_, { storage }) =>
      storage.sql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
        .toArray(),
    );
  const before = await tables();
  const registrations = await catalog.getRepoTableRows({
    tableName: 'repos',
  });
  expect(registrations.result._tag).toBe('Success');
  await evictDurableObject(repo);
  expect(
    (await repo.readEvaluatedCommand({ aggregateIndex: 1 })).result,
  ).toMatchObject({ _tag: 'Failure', failure: { code } });
  expect(await tables()).toEqual(before);
  expect(
    (await catalog.getRepoTableRows({ tableName: 'repos' })).result,
  ).toEqual(registrations.result);
}

it('refuses a cold read before accepting the SystemSpec without changing tables or registration', async () => {
  await checkColdRefusal('system-spec-not-accepted');
});

it('refuses a cold read of unstamped tables without changing tables or registration', async () => {
  await registerAccount();
  await runInDurableObject(versionRepo('acc_layout'), (_, { storage }) => {
    storage.sql.exec('CREATE TABLE legacy (id INTEGER PRIMARY KEY)');
  });
  await checkColdRefusal('migratable-do-repo-storage-reset-required');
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
  if ('_tag' in first.success) expect.fail(first.success.diagnostic);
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
  const original = (await source.getAggregateCommand({ aggregateIndex: 1 }))
    .result;
  if (
    original._tag === 'Failure' ||
    original.success?.origin !== 'operation' ||
    !original.success.outcome
  ) {
    expect.fail('Expected the finalized Aggregate command');
  }
  expect(original.success.outcome).toEqual({
    _tag: 'Success',
    success: null,
    finalizedAt: expect.any(Date),
  });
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
  // The Archive already committed, but the lost publication reply left
  // the complete evaluation in the outbox. A read outage must not hide it.
  const unavailable = vi
    .spyOn(AggregateVersionArchive.prototype, 'getPage')
    .mockRejectedValue(new Error('Archive read unavailable'));
  const recovered = await source.executeCommand({ aggregateIndex: 1 });
  unavailable.mockRestore();
  expect(recovered.result).toMatchObject({
    _tag: 'Success',
    success: original.success,
  });
  expect(await pendingPublicationIndices()).toEqual([1]);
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
  const retainedEvaluation = (
    await archive.getEvaluatedCommand({ aggregateIndex: 1 })
  ).result;
  expect(retainedEvaluation).toMatchObject({
    _tag: 'Success',
    success: { id, aggregateIndex: 1, outcome: original.success.outcome },
  });
  expect(
    (await avr.readEvaluatedCommand({ aggregateIndex: 1 })).result,
  ).toEqual(retainedEvaluation);
  await evictDurableObject(avr);
  expect(
    (await avr.readEvaluatedCommand({ aggregateIndex: 1 })).result,
  ).toEqual(retainedEvaluation);
  await evictDurableObject(source);
  const retained = (await source.getAggregateCommand({ aggregateIndex: 1 }))
    .result;
  expect(retained).toEqual(original);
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
  if ('_tag' in sibling.success) expect.fail(sibling.success.diagnostic);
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
  origin: 'direct' as const,
  operations: [],
};

function dispositions(count: number) {
  let previousDispositionChainHash = genesisDispositionChainHash();
  return Array.from({ length: count }, (_, offset) => {
    const aggregateIndex = offset + 1;
    const id =
      `cmd_history_${String(aggregateIndex).padStart(3, '0')}` as const;
    const outcome = {
      _tag: 'Success' as const,
      success: null,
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

async function registerPhone(aggregateId: string) {
  await registerAccount();
  const { claims } = viewerIdentity(aggregateId);
  const source = aggregateChain(aggregateId);
  const phone = { nodeId: 'phone', sessionName: 'viewer', ...actor };
  const registration = await source.registerNode({
    ...phone,
    claims,
    aggregateVersion: 1,
    create: true,
  });
  expect(registration.result).toEqual({ _tag: 'Success', success: true });
  return {
    phone,
    source,
    history: versionChain(aggregateId),
    binding: {
      systemId: getInstanceSystemId(),
      nodeId: phone.nodeId,
      claims,
      aggregateSessionLock,
    },
  };
}

it.each([
  { repoType: 'AggregateVersionChain', identity: null },
  { repoType: 'AggregateVersionArchive', identity: null },
  { repoType: 'AggregateVersionChain', identity: {} },
  { repoType: 'AggregateVersionArchive', identity: {} },
] as const)(
  'rejects a malformed submission identity $identity before activating $repoType',
  async ({ repoType, identity }) => {
    const catalog = await registerAccount();
    const aggregateId = 'acc_malformed';
    const { claims } = viewerIdentity(aggregateId);
    const rows = dispositions(2);
    const append = vi.spyOn(
      AggregateVersionArchive.prototype,
      'appendEvaluatedCommands',
    );
    const repo =
      repoType === 'AggregateVersionChain'
        ? versionChain(aggregateId)
        : versionArchive(aggregateId, 1);
    const { result } = await repo.appendEvaluatedCommands({
      commands: [
        { ...systemInput, ...rows[0]!, aggregateId },
        {
          ...actor,
          ...receive,
          ...rows[1]!,
          aggregateId,
          origin: 'session',
          claims: { ...claims, identity },
          nodeId: 'phone',
          sessionName: 'viewer',
          sessionId: 'sesn_broken',
          sessionIndex: 1,
          pushIndex: 1,
          operations: [],
        },
      ],
    });
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-submission-identity-invalid' },
    });
    if (repoType === 'AggregateVersionChain') {
      expect(append).not.toHaveBeenCalled();
    }
    expect((await catalog.getRepoRegistrations({ repoType })).result).toEqual({
      _tag: 'Success',
      success: [],
    });
    expect(
      await runInDurableObject(repo, (_, { storage }) =>
        storage.sql
          .exec(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'",
          )
          .toArray(),
      ),
    ).toEqual([]);
  },
);

it('recovers only the phone pushes after compaction across full Archives', async () => {
  const aggregateId = 'acc_phone';
  const { phone, source, history, binding } = await registerPhone(aggregateId);
  const commands = Array.from({ length: 55 }, (_, i) => ({
    ...phone,
    claims: binding.claims,
    ...receive,
    aggregateId,
    sessionId: 'sesn_phone' as const,
    sessionIndex: i + 1,
    pushIndex: i + 1,
  }));
  const compacted = async () => {
    const { result }: IRpcEnvelope<IRepoTableData> =
      await source.getRepoTableRows({
        tableName: 'commandProgress',
      });
    if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
    return result.success.rows[0];
  };
  const full = async (first: number) =>
    runInDurableObject(versionArchive(aggregateId, first), instance => {
      vi.spyOn(instance.db, 'transaction').mockImplementationOnce(() => {
        throw new Error('SQLITE_FULL');
      });
    });

  const prefix = await source.admitFromAggregateNode({
    commands: commands.slice(0, 50),
  });
  expect(prefix.result._tag).toBe('Success');
  await expect
    .poll(compacted, { timeout: 15000 })
    .toMatchObject({ compactedThroughIndex: 50 });
  await full(1);
  const middle = await source.admitFromAggregateNode({
    commands: commands.slice(50, 52),
  });
  expect(middle.result._tag).toBe('Success');
  await expect.poll(compacted).toMatchObject({ compactedThroughIndex: 52 });
  await full(51);
  const unrelated = await source.admitDirectCommand({
    command: {
      ...receive,
      aggregateId,
      origin: 'direct',
    },
  });
  expect(unrelated.result._tag).toBe('Success');
  await expect.poll(compacted).toMatchObject({ compactedThroughIndex: 53 });
  await full(53);
  const suffix = await source.admitFromAggregateNode({
    commands: commands.slice(52),
  });
  expect(suffix.result._tag).toBe('Success');
  await expect.poll(compacted).toMatchObject({ compactedThroughIndex: 56 });
  await evictDurableObject(history);
  const visited: number[] = [];
  const read = AggregateVersionArchive.prototype.getNodePushPage;
  const pages = vi
    .spyOn(AggregateVersionArchive.prototype, 'getNodePushPage')
    .mockImplementation(function (this: AggregateVersionArchive, props) {
      visited.push(this.key.firstAggregateIndex);
      return read.call(this, props);
    });

  const request = { ...binding, afterPushIndex: 50, through: 56 };
  const first = await history.readPushResolutions(request);
  expect(first.result).toMatchObject({
    _tag: 'Success',
    success: {
      through: 56,
      hasMore: true,
      resolutions: [{ pushIndex: 51 }, { pushIndex: 52 }],
    },
  });
  const second = await history.readPushResolutions({
    ...request,
    afterPushIndex: 52,
  });
  expect(second.result).toMatchObject({
    _tag: 'Success',
    success: {
      through: 56,
      hasMore: false,
      resolutions: [{ pushIndex: 53 }, { pushIndex: 54 }, { pushIndex: 55 }],
    },
  });
  expect(visited).toEqual([51, 54]);
  const lower = await history.readPushResolutions({
    ...request,
    afterPushIndex: 52,
    through: 55,
  });
  expect(lower.result).toMatchObject({
    _tag: 'Success',
    success: {
      through: 55,
      hasMore: false,
      resolutions: [
        { pushIndex: 53, aggregateIndex: 54 },
        { pushIndex: 54, aggregateIndex: 55 },
      ],
    },
  });
  expect(visited).toEqual([51, 54, 54]);
  const clipped = await history.readPushResolutions({
    ...request,
    through: 51,
  });
  expect(clipped.result).toMatchObject({
    _tag: 'Success',
    success: { resolutions: [{ pushIndex: 51 }], hasMore: false },
  });
  // The unrelated Archive starts at 53, so a read through 53 must finish Archive 51.
  pages.mockImplementationOnce(
    async function (this: AggregateVersionArchive, props) {
      return read.call(this, { ...props, through: 51 });
    },
  );
  const truncated = await history.readPushResolutions({
    ...request,
    through: 53,
  });
  expect(truncated.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-history-missing' },
  });
  expect(visited).toEqual([51, 54, 54, 51]);
}, 30000);

const mismatch = 'aggregate-push-binding-mismatch';
const producerMismatch = 'node-admission-identity-mismatch';
const { origin: lockOrigin } = aggregateSessionLock;
it.each([
  { name: 'System', change: { systemId: 'other' }, code: mismatch },
  { name: 'Aggregate', claims: { aggregateId: 'acc_other' }, code: mismatch },
  { name: 'release', lock: { aggregateVersion: 2 }, code: mismatch },
  {
    name: 'Actor',
    lock: { contracts: {}, origin: { ...lockOrigin, actorName: 'auditor' } },
    code: producerMismatch,
  },
  {
    name: 'Actor version',
    lock: { origin: { ...lockOrigin, actorVersion: 2 } },
    code: 'actor-version-unsupported',
  },
  {
    name: 'identity',
    claims: { identity: { userId: 'other' } },
    code: producerMismatch,
  },
  {
    name: 'expired access',
    claims: { expiresAt: 1 },
    code: 'session-access-expired',
  },
  {
    name: 'identity bindings',
    claims: {
      identityBindings: { other: { contractVersion: 1, identityBindings: {} } },
    },
    code: mismatch,
  },
  { name: 'Session', lock: { sessionName: 'other' }, code: producerMismatch },
  {
    name: 'Node',
    change: { nodeId: 'unregistered' },
    code: 'node-producer-not-registered',
  },
])(
  'rejects a mismatched $name before private recovery',
  async ({ change, claims, lock, code }) => {
    const { history, binding } = await registerPhone('acc_binding');
    const page = await history.readPushResolutions({
      ...binding,
      ...change,
      claims: { ...binding.claims, ...claims },
      aggregateSessionLock: { ...aggregateSessionLock, ...lock },
      afterPushIndex: 0,
      through: 1,
    });
    expect(page.result).toMatchObject({ _tag: 'Failure', failure: { code } });
  },
);

it('resolves an empty-delta failure only for the registered Session and refuses a gap before append', async () => {
  const aggregateId = 'acc_failure';
  const { phone, history, binding } = await registerPhone(aggregateId);
  const { claims } = binding;
  const outcome = {
    _tag: 'Failure' as const,
    failure: denied,
    finalizedAt: new Date(1001),
  };
  const evidence = {
    ...phone,
    ...receive,
    aggregateId,
    pushIndex: 1,
    sessionId: 'sesn_phone' as const,
    sessionIndex: 7,
    id: 'cmd_failed' as const,
    aggregateIndex: 1,
    outcome,
    dispositionChainHash: advanceDispositionChainHash({
      previousDispositionChainHash: genesisDispositionChainHash(),
      aggregateIndex: 1,
      commandId: 'cmd_failed',
      outcome,
    }),
  };
  const command = {
    ...evidence,
    origin: 'session' as const,
    claims,
    operations: [],
  };
  const reply = await history.appendEvaluatedCommands({ commands: [command] });
  expect(reply.result._tag).toBe('Success');
  const request = { ...binding, afterPushIndex: 0, through: 2 };
  const resolved = {
    _tag: 'Success',
    success: {
      through: 1,
      hasMore: false,
      resolutions: [{ ...evidence, identity: claims.identity }],
    },
  };
  expect((await history.readPushResolutions(request)).result).toEqual(resolved);
  const restricted = await history.readPushResolutions({
    ...request,
    aggregateSessionLock: { ...aggregateSessionLock, contracts: {} },
  });
  expect(restricted.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-push-binding-mismatch' },
  });
  const gap = await history.appendEvaluatedCommands({
    commands: [{ ...command, id: 'cmd_gap', aggregateIndex: 2, pushIndex: 3 }],
  });
  expect(gap.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-push-order-invalid' },
  });
  const archive = versionArchive(aggregateId, 1);
  expect(
    (await archive.getEvaluatedCommand({ aggregateIndex: 2 })).result,
  ).toEqual({ _tag: 'Success', success: null });

  // The Archive already has published pushes. Its unacknowledged tail must stay hidden.
  const next = {
    ...command,
    id: 'cmd_next' as const,
    aggregateIndex: 2,
    pushIndex: 2,
    sessionIndex: 8,
  };
  expect(
    (await archive.appendEvaluatedCommands({ commands: [next] })).result._tag,
  ).toBe('Success');
  const conflict = await history.appendEvaluatedCommands({
    commands: [{ ...next, id: 'cmd_changed' }],
  });
  expect(conflict.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-version-archive-command-mismatch' },
  });
  const page = await history.getEvaluatedCommandPage({ afterIndex: 1 });
  expect(page.result).toEqual({
    _tag: 'Success',
    success: { rows: [], lastIndex: 1 },
  });
  expect((await history.readPushResolutions(request)).result).toEqual(resolved);
});

const phoneInput = {
  ...receive,
  origin: 'session' as const,
  sessionId: 'sesn_phone' as const,
  operations: [],
};

it('returns one indivisible evaluation over 1 MiB and resumes at the next push', async () => {
  const aggregateId = 'acc_large';
  const { history, binding, phone } = await registerPhone(aggregateId);
  const commands = dispositions(3).map(row => ({
    ...phoneInput,
    ...phone,
    ...row,
    aggregateId,
    claims: binding.claims,
    payload:
      row.aggregateIndex === 2 ? JSON.stringify('é'.repeat(512 * 1024)) : '{}',
    sessionIndex: row.aggregateIndex,
    pushIndex: row.aggregateIndex,
  }));
  const published = await history.appendEvaluatedCommands({ commands });
  expect(published.result._tag).toBe('Success');
  for (const afterPushIndex of [0, 1, 2]) {
    const { result } = await history.readPushResolutions({
      ...binding,
      afterPushIndex,
      through: 3,
    });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    expect(result.success.resolutions.map(row => row.pushIndex)).toEqual([
      afterPushIndex + 1,
    ]);
    expect(result.success.hasMore).toBe(afterPushIndex < 2);
  }
});

it('rolls back commands and the Node push index when an Archive push position conflicts', async () => {
  const aggregateId = 'acc_conflict';
  const { binding, phone } = await registerPhone(aggregateId);
  const archive = versionArchive(aggregateId, 1);
  const { result } = await archive.appendEvaluatedCommands({
    commands: dispositions(2).map(row => ({
      ...phoneInput,
      ...phone,
      ...row,
      aggregateId,
      claims: binding.claims,
      sessionIndex: row.aggregateIndex,
      pushIndex: 1,
    })),
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-version-archive-append-failed' },
  });
  const retained = await runInDurableObject(archive, ({ db, schema }) => ({
    commands: db.select().from(schema.commands).all(),
    nodes: db.select().from(schema.nodePushes).all(),
  }));
  expect(retained).toEqual({ commands: [], nodes: [] });
});

it('bounds reads within one Archive and rejects a truncated or overlapping reply', async () => {
  const aggregateId = 'acc_page';
  const { history, binding, phone } = await registerPhone(aggregateId);
  const commands = dispositions(65).map(row => ({
    ...phoneInput,
    ...phone,
    ...row,
    aggregateId,
    claims: binding.claims,
    sessionIndex: row.aggregateIndex,
    pushIndex: row.aggregateIndex,
  }));
  for (const page of [commands.slice(0, 64), commands.slice(64)]) {
    const result = await history.appendEvaluatedCommands({ commands: page });
    expect(result.result._tag).toBe('Success');
  }
  const first = await history.readPushResolutions({
    ...binding,
    afterPushIndex: 0,
    through: 65,
  });
  if (first.result._tag === 'Failure') {
    expect.fail(first.result.failure.message);
  }
  expect(first.result.success.hasMore).toBe(true);
  expect(first.result.success.resolutions).toHaveLength(64);
  const request = { ...binding, afterPushIndex: 64, through: 65 };
  const last = await history.readPushResolutions(request);
  expect(last.result).toMatchObject({
    _tag: 'Success',
    success: { resolutions: [{ pushIndex: 65 }], hasMore: false },
  });
  const read = vi.spyOn(AggregateVersionArchive.prototype, 'getNodePushPage');
  for (const { reason, rows } of [
    { reason: 'truncated', rows: [] },
    { reason: 'overlapping', rows: commands.slice(63) },
  ]) {
    read.mockResolvedValueOnce({
      result: { _tag: 'Success', success: { commands: rows, hasMore: false } },
      telemetry: emptyTelemetryBatch(),
    });
    expect(
      (await history.readPushResolutions(request)).result,
      reason,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-history-missing' },
    });
  }
});

function liveBinding() {
  const key = versionKey('acc_overlap');
  const { claims } = viewerIdentity(key.aggregateId);
  const request = {
    systemId: key.systemId,
    claims,
    aggregateSessionLock,
    nodeId: 'phone',
    afterPushIndex: 1,
    through: 5,
  };
  return { key, request };
}

it('returns only the missing contiguous pushes from an overlapping live batch', () => {
  const { key, request } = liveBinding();
  const [covered, missing] = dispositions(2).map(row => ({
    ...phoneInput,
    ...actor,
    ...row,
    aggregateId: key.aggregateId,
    nodeId: request.nodeId,
    claims: request.claims,
    sessionName: 'viewer',
    sessionIndex: row.aggregateIndex,
    pushIndex: row.aggregateIndex,
  }));
  const next = { ...missing!, aggregateIndex: 5 };
  const batch = [
    covered!,
    { ...next, aggregateVersion: 2, aggregateIndex: 2 },
    { ...next, nodeId: 'peer', aggregateIndex: 3 },
    { ...systemInput, ...dispositions(4)[3]!, aggregateId: key.aggregateId },
    next,
  ];
  expect(
    Effect.runSync(resolveAggregatePushes({ key, request, commands: batch })),
  ).toMatchObject([{ id: next.id, pushIndex: 2, aggregateIndex: 5 }]);
});

it.each([
  {
    name: 'identity on an already covered push',
    change: {
      pushIndex: 1,
      claims: { identity: { userId: 'one', extra: 'other' } },
    },
    code: mismatch,
  },
  { name: 'contract version', change: { contractVersion: 2 }, code: mismatch },
  {
    name: 'push gap',
    change: { pushIndex: 3 },
    code: 'aggregate-push-order-invalid',
  },
  {
    name: 'index beyond the requested cut',
    change: { aggregateIndex: 6 },
    code: 'aggregate-push-order-invalid',
  },
])('rejects an invalid $name during live recovery', ({ change, code }) => {
  const { key, request } = liveBinding();
  const command = {
    ...phoneInput,
    ...actor,
    ...dispositions(2)[1]!,
    aggregateId: key.aggregateId,
    nodeId: request.nodeId,
    sessionName: 'viewer',
    sessionIndex: 2,
    pushIndex: 2,
    ...change,
    claims: { ...request.claims, ...change.claims },
  };
  expect(
    Effect.runSyncExit(
      resolveAggregatePushes({ key, request, commands: [command] }),
    ),
  ).toMatchObject({
    _tag: 'Failure',
    cause: { reasons: [{ error: { code } }] },
  });
});

it('withholds an empty recovery page if access changes during activation', async () => {
  const { history, binding } = await registerPhone('acc_revoke');
  vi.spyOn(AggregateVersionRepo.prototype, 'checkSessionAccess')
    .mockResolvedValueOnce({
      result: { _tag: 'Success', success: 0 },
      telemetry: emptyTelemetryBatch(),
    })
    .mockResolvedValueOnce({
      result: { _tag: 'Success', success: null },
      telemetry: emptyTelemetryBatch(),
    });
  const page = await history.readPushResolutions({
    ...binding,
    afterPushIndex: 0,
    through: 0,
  });
  expect(page.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-access-revoked' },
  });
});

it('rolls Aggregate Archives over without losing retries, checkpoints, or archived pages after eviction', async () => {
  const { history, binding, phone } = await registerPhone('acc_archive');
  const firstArchive = versionArchive('acc_archive', 1);
  const request = { ...binding, afterPushIndex: 0, through: 3 };
  const rows = dispositions(3);
  const common = {
    ...receive,
    ...actor,
    aggregateId: 'acc_archive',
    operations: [],
  };
  const commands = [
    {
      ...common,
      ...rows[0]!,
      ...phone,
      claims: binding.claims,
      origin: 'session' as const,
      sessionId: 'sesn_phone' as const,
      pushIndex: 1,
      sessionIndex: 1,
    },
    {
      ...common,
      ...rows[1]!,
      origin: 'direct' as const,
      claims: { identity: { userId: 'one', team: 'other' }, claims: {} },
    },
    {
      ...common,
      ...rows[2]!,
      ...phone,
      claims: binding.claims,
      origin: 'session' as const,
      sessionId: 'sesn_replayed' as const,
      aggregateVersion: 2,
      nodeId: 'other',
      pushIndex: 1,
      sessionIndex: 1,
    },
  ];
  const published = () =>
    runInDurableObject(history, ({ db, schema }) => ({
      head: db.select().from(schema.historyHead).get()?.aggregateIndex,
      nodes: db.select().from(schema.nodePushArchives).all(),
    }));
  const nodePushes = (first: number) =>
    runInDurableObject(versionArchive('acc_archive', first), ({ db, schema }) =>
      db.select().from(schema.nodePushes).all(),
    );
  // The first Archive committed index 1, but AVC has not received that acknowledgement.
  expect(
    (await firstArchive.appendEvaluatedCommands({ commands: [commands[0]!] }))
      .result._tag,
  ).toBe('Success');
  await runInDurableObject(firstArchive, instance => {
    const transaction = instance.db.transaction.bind(instance.db);
    vi.spyOn(instance.db, 'transaction').mockImplementationOnce(program =>
      transaction(tx => {
        // Fail after both writes, before commit. Rollover must use the durable tip after rollback.
        program(tx);
        throw new Error('Failed query: insert into commands', {
          cause: new Error('database or disk is full: SQLITE_FULL'),
        });
      }),
    );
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
  expect(
    (await firstArchive.getEvaluatedCommand({ aggregateIndex: 2 })).result,
  ).toEqual({
    _tag: 'Success',
    success: null,
  });
  const unpublished = await runInDurableObject(history, instance =>
    instance.actorVersionRepoFanout.getPage({ afterIndex: 0 }),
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
  expect(await nodePushes(1)).toEqual([
    { nodeId: 'phone', pushIndex: 1, aggregateIndex: 1 },
  ]);
  // Direct commands and evaluations from another release have no original pushes here.
  expect(await nodePushes(2)).toEqual([]);
  expect(await published()).toEqual({ head: 0, nodes: [] });
  expect((await history.readPushResolutions(request)).result).toEqual({
    _tag: 'Success',
    success: { through: 0, resolutions: [], hasMore: false },
  });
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
    instance.actorVersionRepoFanout.getPage({ afterIndex: 1, maxIndex: 3 }),
  );
  expect(page.result).toEqual({
    _tag: 'Success',
    success: { rows: commands.slice(1), lastIndex: 3 },
  });
  expect(
    (await history.appendEvaluatedCommands({ commands })).result._tag,
  ).toBe('Success');
  const complete = {
    head: 3,
    nodes: [
      {
        nodeId: 'phone',
        firstAggregateIndex: 1,
        firstPushIndex: 1,
        lastPushIndex: 1,
      },
    ],
  };
  expect(await published()).toEqual(complete);
  expect((await history.readPushResolutions(request)).result).toMatchObject({
    _tag: 'Success',
    success: {
      through: 3,
      resolutions: [{ pushIndex: 1, id: commands[0]!.id }],
      hasMore: false,
    },
  });
  const changed = { ...commands[0]!, payload: '{"changed":true}' };
  const conflict = await history.appendEvaluatedCommands({
    commands: [changed],
  });
  expect(conflict.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-evaluated-command-mismatch' },
  });
  expect(await published()).toEqual(complete);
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
  const table = schema.actorVersionRepoFanoutSubscribers;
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
      const { result } = await instance.actorVersionRepoFanout.subscribe({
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
        const { result } = await instance.actorVersionRepoFanout.subscribe({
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
      const { result } = await instance.actorVersionRepoFanout.subscribe({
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
testAggregateChain.each([
  ...otherOwners,
  { actorName: 'auditor' },
  { actorVersion: 2 },
  { identity: { userId: 'two' } },
])(
  'refuses a publication from %j before writing Actor history',
  async changed => {
    await registerAccount();
    const { key, actorChain: history } = viewerIdentity('acc_guard');
    const archive: Pick<
      AggregateActorExposedArchive,
      'getPage' | 'appendExposedCommands'
    > = Effect.runSync(
      getAggregateActorExposedArchive({
        key: { ...key, firstAggregateIndex: 1 },
      }),
    );
    expect(
      (
        await history.initializeCheckpoint({
          sourceKey: key,
          checkpoint: genesis,
        })
      ).result._tag,
    ).toBe('Success');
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
    // Another release shares the Chain but has no checkpoint here. The Archive
    // is always bound to the complete version pair.
    const otherVersion =
      'aggregateVersion' in changed || 'actorVersion' in changed;
    expect(
      (await history.appendExposedCommands(publication)).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: otherVersion
          ? 'actor-initial-checkpoint-missing'
          : 'projection-history-source-mismatch',
      },
    });
    expect(
      (await archive.appendExposedCommands(publication)).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'projection-history-source-mismatch' },
    });
    const pages: Pick<AggregateActorChain, 'readBrowserPage'> = history;
    expect(
      (
        await pages.readBrowserPage({
          sourceKey: key,
          afterIndex: 0,
          modelNames: [],
        })
      ).result,
    ).toMatchObject({ success: { ownerIndex: 0, commands: [] } });
    expect(
      (
        await archive.getPage({
          afterAggregateIndex: 0,
          throughAggregateIndex: 1,
          limit: 1,
        })
      ).result,
    ).toEqual({ _tag: 'Success', success: { commands: [] } });
  },
);

testAggregateChain(
  'retries a lost Aggregate Actor Archive reply across eviction without losing Node resolutions',
  async () => {
    await registerAccount();
    const { key: sourceKey, actorChain: history } =
      viewerIdentity('acc_archiveRetry');
    const pages: Pick<
      AggregateActorChain,
      'readBrowserPage' | 'readExposedCommands'
    > = history;
    const archive: Pick<
      AggregateActorExposedArchive,
      'appendExposedCommands' | 'getPage'
    > = Effect.runSync(
      getAggregateActorExposedArchive({
        key: { ...sourceKey, firstAggregateIndex: 1 },
      }),
    );
    expect(
      (await history.initializeCheckpoint({ sourceKey, checkpoint: genesis }))
        .result._tag,
    ).toBe('Success');
    const commands = Array.from({ length: 64 }, (_, i) => ({
      ...firstPublication,
      aggregateIndex: i + 1,
      id: `cmd_archive_${String(i + 1).padStart(2, '0')}` as const,
      commandResolution:
        i > 2
          ? null
          : {
              nodeId: i === 1 ? 'node_foreign' : 'node_writer',
              pushIndex: i === 2 ? 2 : 1,
              sessionName: 'viewer',
              claims: {
                aggregateId: sourceKey.aggregateId,
                identity: sourceKey.identity,
              },
              outcome:
                i === 2
                  ? {
                      _tag: 'Success' as const,
                      success: null,
                      finalizedAt: new Date(i),
                    }
                  : {
                      _tag: 'Failure' as const,
                      failure: denied,
                      finalizedAt: new Date(i),
                    },
            },
    }));
    const first = { sourceKey, commands };
    expect((await history.appendExposedCommands(first)).result._tag).toBe(
      'Success',
    );
    const append = AggregateActorExposedArchive.prototype.appendExposedCommands;
    vi.spyOn(
      AggregateActorExposedArchive.prototype,
      'appendExposedCommands',
    ).mockImplementationOnce(
      async function (this: AggregateActorExposedArchive, input) {
        const reply = await append.call(this, input);
        expect(reply.result._tag).toBe('Success');
        throw new Error('Lost Aggregate Actor Archive reply');
      },
    );
    const next = {
      sourceKey,
      commands: [
        {
          ...firstPublication,
          aggregateIndex: 65,
          id: 'cmd_archive_65' as const,
          commandResolution: null,
        },
      ],
    };
    const transportFailure = {
      _tag: 'Failure',
      failure: { code: 'actor-archive-transport-failed' },
    };
    expect((await history.appendExposedCommands(next)).result).toMatchObject(
      transportFailure,
    );
    expect(
      (await history.getCheckpoint({ sourceKey, index: 65 })).result._tag,
    ).toBe('Failure');
    expect(
      (
        await archive.getPage({
          afterAggregateIndex: 0,
          throughAggregateIndex: 3,
          limit: 3,
        })
      ).result,
    ).toEqual({ _tag: 'Success', success: { commands: commands.slice(0, 3) } });
    await evictDurableObject(history);
    expect((await history.appendExposedCommands(next)).result._tag).toBe(
      'Success',
    );
    await evictDurableObject(history);
    vi.spyOn(
      AggregateActorExposedArchive.prototype,
      'getPage',
    ).mockRejectedValueOnce(new Error('Actor Archive unavailable'));
    expect(
      (await history.getCheckpoint({ sourceKey, index: 1 })).result,
    ).toMatchObject(transportFailure);
    expect((await history.appendExposedCommands(first)).result._tag).toBe(
      'Success',
    );
    const conflict = {
      sourceKey,
      commands: [{ ...commands[0]!, commandResolution: null }],
    };
    for (const destination of [history, archive]) {
      expect(
        (await destination.appendExposedCommands(conflict)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'exposed-command-conflict' },
      });
    }
    const owner = {
      sourceKey,
      throughIndex: 65,
      nodeId: 'node_writer',
      sessionName: 'viewer',
    };
    expect((await history.getResolvedThrough(owner)).result).toEqual({
      _tag: 'Success',
      success: 2,
    });
    expect(
      (await history.getResolvedThrough({ ...owner, sessionName: 'other' }))
        .result,
    ).toMatchObject({ failure: { code: 'node-recovery-caller-mismatch' } });
    expect(
      (await history.getCheckpoint({ sourceKey, index: 1 })).result,
    ).toMatchObject({
      success: {
        ownerIndex: 1,
        dispositionChainHash: firstPublication.dispositionChainHash,
      },
    });
    expect(
      (
        await pages.readExposedCommands({
          sourceKey,
          afterIndex: 63,
          throughIndex: 65,
          limit: 2,
        })
      ).result,
    ).toEqual({ _tag: 'Success', success: [commands[63], next.commands[0]] });
    const page = await pages.readBrowserPage({
      sourceKey,
      afterIndex: 0,
      modelNames: [],
    });
    if (page.result._tag === 'Failure') {
      expect.fail(page.result.failure.message);
    }
    expect(page.result.success.ownerIndex).toBe(65);
    expect(page.result.success.commands).toHaveLength(64);
    for (const command of page.result.success.commands) {
      expect(command.failure).toBeNull();
      expect(command).not.toHaveProperty('pushIndex');
      expect(command).not.toHaveProperty('commandResolution');
    }
  },
);

testAggregateChain(
  'bounds Aggregate Actor pages and refuses gaps after an imported checkpoint',
  async () => {
    await registerAccount();
    const { key: sourceKey, actorChain: history } =
      viewerIdentity('acc_actorBacklog');
    const checkpoint = {
      caughtUpThrough: 246,
      dispositionChainHash: 'b'.repeat(64),
    };
    const first = checkpoint.caughtUpThrough;
    expect(
      (await history.initializeCheckpoint({ sourceKey, checkpoint })).result
        ._tag,
    ).toBe('Success');
    const commands = Array.from({ length: 65 }, (_, offset) => ({
      ...firstPublication,
      aggregateIndex: first + offset + 1,
      id: `cmd_backlog_${first + offset + 1}` as const,
      commandResolution: null,
    }));
    expect(
      (await history.appendExposedCommands({ sourceKey, commands })).result,
    ).toMatchObject({ failure: { code: 'exposed-command-invalid' } });
    const fullPage = { sourceKey, commands: commands.slice(0, 64) };
    expect((await history.appendExposedCommands(fullPage)).result._tag).toBe(
      'Success',
    );
    expect((await history.appendExposedCommands(fullPage)).result._tag).toBe(
      'Success',
    );
    expect(
      (await history.initializeCheckpoint({ sourceKey, checkpoint })).result
        ._tag,
    ).toBe('Success');
    for (const changed of [
      { caughtUpThrough: first + 1 },
      { dispositionChainHash: 'a'.repeat(64) },
    ]) {
      expect(
        (
          await history.initializeCheckpoint({
            sourceKey,
            checkpoint: { ...checkpoint, ...changed },
          })
        ).result,
      ).toMatchObject({
        failure: { code: 'actor-initial-checkpoint-conflict' },
      });
    }
    expect(
      (await history.getCheckpoint({ sourceKey, index: first })).result,
    ).toMatchObject({
      success: {
        ownerIndex: first,
        dispositionChainHash: checkpoint.dispositionChainHash,
      },
    });
    const tip = first + 64;
    await runInDurableObject(history, ({ db, schema }) =>
      db
        .delete(schema.exposedCommands)
        .where(eq(schema.exposedCommands.ownerIndex, tip))
        .run(),
    );
    const pages: Pick<AggregateActorChain, 'readBrowserPage'> = history;
    for (const [afterIndex, code] of [
      [first - 1, 'session-replay-cursor-invalid'],
      [tip - 1, 'projection-history-command-missing'],
    ] as const) {
      const reply = await pages.readBrowserPage({
        sourceKey,
        afterIndex,
        modelNames: [],
      });
      expect(reply.result).toMatchObject({
        _tag: 'Failure',
        failure: { code },
      });
    }
  },
);

async function initializeRemoteProjection(
  key: ReturnType<typeof viewerIdentity>['key'],
) {
  const repo = Effect.runSync(getAggregateActorVersionRepo({ key }));
  await expect
    .poll(async () => (await repo.getInitializationStatus()).result, {
      timeout: 10000,
    })
    .toEqual({ _tag: 'Success', success: { status: 'ready' } });
}

testAggregateChain(
  'withholds Aggregate private replay when retained capabilities disappear during an Archive read',
  async () => {
    await registerAccount();
    const {
      key: sourceKey,
      claims,
      actorChain: history,
    } = viewerIdentity('acc_actorPrivacy');
    await initializeRemoteProjection(sourceKey);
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
      outcome: {
        _tag: 'Failure' as const,
        failure: denied,
        finalizedAt: new Date(42),
      },
    };
    const rows = Array.from({ length: 65 }, (_, i) => ({
      ...firstPublication,
      aggregateIndex: i + 1,
      id: `cmd_actorPrivacy_${String(i + 1).padStart(2, '0')}` as const,
      commandResolution: i === 0 ? commandResolution : null,
    }));
    for (const commands of [rows.slice(0, 64), rows.slice(64)]) {
      const publication = await history.appendExposedCommands({
        sourceKey,
        commands,
      });
      expect(publication.result._tag).toBe('Success');
    }
    const { socket: observer, frames } = observeSocket(
      await history.fetch(viewerRequest(claims, nodeId)),
    );
    await expect.poll(() => frames.at(-1)?.type).toBe('ready');
    frames.length = 0;
    let entered = false;
    const resume = Promise.withResolvers<void>();
    const readPage = AggregateActorExposedArchive.prototype.getPage;
    vi.spyOn(
      AggregateActorExposedArchive.prototype,
      'getPage',
    ).mockImplementation(
      async function (this: AggregateActorExposedArchive, props) {
        entered = true;
        await resume.promise;
        return readPage.call(this, props);
      },
    );
    const messages = vi.spyOn(AggregateActorChain.prototype, 'onMessage');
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
      await expect
        .poll(() => frames)
        .toEqual([
          { type: 'state-required', reason: 'connection-state-invalid' },
        ]);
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
  },
);

it.each(otherOwners)(
  'refuses the Actor projection subscriber for source %j',
  async changed => {
    await registerAccount();
    const { key, repo, projection } = viewer('acc_source');
    await initializeActorProjection(repo);
    const before = await projection();
    await runInDurableObject(repo, instance => {
      expect(() =>
        instance.actorVersionRepoFanoutSubscriber({ ...key, ...changed }),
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
    using subscriber = await repo.actorVersionRepoFanoutSubscriber(key);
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
      origin: 'session' as const,
      nodeId: index === 0 ? 'node_pending' : `node_peer_${index}`,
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
  const subscriber = await repo.actorVersionRepoFanoutSubscriber(key);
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
    pending.flatMap(row => (row.recipient ? [row.aggregateIndex] : [])),
  ).toEqual([1]);
  expect(pending[0]?.recipient).toEqual({
    nodeId: 'node_pending',
    sessionName: 'viewer',
    pushIndex: 1,
    claims: { identity: claims.identity, aggregateId: claims.aggregateId },
  });
  expect(pending[0]).toMatchObject({
    disposition: fullPage[0]!.outcome._tag,
    finalizedAt: fullPage[0]!.outcome.finalizedAt.getTime(),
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

testAggregateChain(
  'keeps cold Actor history available under the actual retired System while refusing retained and new socket disclosure',
  async () => {
    const systemRepo = await registerAccount();
    const {
      key,
      claims,
      actorChain: history,
    } = viewerIdentity('acc_actorRetired');
    await initializeRemoteProjection(key);
    const nodeId = 'node_actorRetired';
    const commandResolution = {
      nodeId,
      pushIndex: 1,
      sessionName: 'viewer',
      claims: { aggregateId: claims.aggregateId, identity: claims.identity },
      outcome: {
        _tag: 'Success' as const,
        success: null,
        finalizedAt: new Date(5),
      },
    };
    const publication = {
      ...firstPublication,
      id: 'cmd_actorRetired' as const,
      commandResolution,
    };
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
    const original = readExecutingSystemSpec();
    const select = (spec: typeof original) => {
      env.ZEROSPIN_SYSTEM_SPEC_HASH = spec.hash;
      configureServingSystemSpec(
        JSON.stringify({ spec, ownerReleases: listPinnedOwnerReleases() }),
      );
    };
    select(spec);

    try {
      await evictDurableObject(history);
      expect(
        (await history.getCheckpoint({ sourceKey: key, index: 1 })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: {
          ownerIndex: 1,
          dispositionChainHash: publication.dispositionChainHash,
        },
      });
      const retainedHistory: Pick<AggregateActorChain, 'readExposedCommands'> =
        history;
      expect(
        (
          await retainedHistory.readExposedCommands({
            sourceKey: key,
            afterIndex: 0,
            throughIndex: 1,
            limit: 1,
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: [{ id: publication.id }] });
      const recovery = await history.getResolvedThrough({
        sourceKey: key,
        nodeId,
        sessionName: 'viewer',
        throughIndex: 1,
      });
      expect(recovery.result).toEqual({ _tag: 'Success', success: 1 });
      const resume = { ...startReplay, nodeId };
      retained.socket.send(JSON.stringify(resume));
      await expect.poll(retained.closed).toBe(4003);
      const fresh = observeSocket(
        await history.fetch(viewerRequest(claims, nodeId, '?_pk=retired_new')),
      );

      await expect.poll(fresh.closed).toBe(4003);
      expect(
        [...retained.frames, ...fresh.frames].filter(
          frame => frame.type === 'commands',
        ),
      ).toEqual([]);
      fresh.socket.close();
    } finally {
      select(original);
      retained.socket.close();
    }
  },
);

testAggregateChain(
  'recovers both live streams from the alarm and hibernated attachment after both producers commit',
  async () => {
    await registerAccount();
    const {
      key,
      claims,
      actorChain: history,
    } = viewerIdentity('acc_hibernate');
    await initializeRemoteProjection(key);
    const nodeId = 'node_hibernate';
    const source = aggregateChain(key.aggregateId);
    const session = {
      ...actor,
      sessionName: 'viewer',
      aggregateVersion: 1,
      nodeId,
      claims,
    };
    expect(
      (await source.registerNode({ ...session, create: true })).result,
    ).toEqual({ _tag: 'Success', success: true });
    const { socket, frames } = observeSocket(
      await history.fetch(viewerRequest(claims, nodeId)),
    );
    try {
      await expect.poll(() => frames.at(-1)?.type).toBe('ready');
      socket.send(JSON.stringify({ ...startReplay, nodeId }));
      await expect.poll(() => frames.at(-1)?.type).toBe('replay-complete');
      socket.send(
        JSON.stringify({ type: 'subscribeHistory', afterActorCommandIndex: 0 }),
      );
      const cursor = () =>
        runInDurableObject(
          history,
          instance => [...instance.getConnections()][0]?.state,
        );
      await expect
        .poll(cursor)
        .toMatchObject({ deliveredThrough: 0, historyDeliveredThrough: 0 });
      // Lose the in-memory wake. Both append RPCs still have to acknowledge durable work.
      await runInDurableObject(history, instance => {
        vi.spyOn(instance.repoAlarms, 'start').mockImplementation(() => {});
      });
      frames.length = 0;
      socket.send(
        JSON.stringify({
          type: 'pushAggregateCommand',
          command: {
            ...receive,
            ...session,
            aggregateId: key.aggregateId,
            sessionId: 'sesn_hibernate',
            sessionIndex: 1,
            pushIndex: 1,
          },
        }),
      );
      await expect
        .poll(() => frames[0])
        .toMatchObject({
          type: 'aggregateCommandAdmission',
          admission: { _tag: 'Admitted' },
        });
      expect((await source.executeCommandsThrough(1)).result._tag).toBe(
        'Success',
      );
      await expect
        .poll(
          async () =>
            (await history.getCheckpoint({ sourceKey: key, index: 1 })).result
              ._tag,
        )
        .toBe('Success');
      await expect
        .poll(async () => (await history.readPage({ limit: 1 })).result)
        .toMatchObject({ success: { commands: [{ actorCommandIndex: 1 }] } });
      expect(frames).toHaveLength(1);
      await evictDurableObject(history);
      await runDurableObjectAlarm(history);
      await expect
        .poll(() => frames.slice(1))
        .toMatchObject([
          { type: 'commands', commands: [{ aggregateIndex: 1, pushIndex: 1 }] },
          {
            type: 'historyCommand',
            command: { actorCommandIndex: 1, sessionId: 'sesn_hibernate' },
          },
        ]);
      expect(await cursor()).toMatchObject({
        deliveredThrough: 1,
        historyDeliveredThrough: 1,
      });
    } finally {
      socket.close();
    }
  },
);
