import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { makeZerospinError } from '@zerospin/error';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { serviceAgentRepoMigratableDORepoConfig } from '../../src/ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import type { IServiceProjectionSubscriber } from '../../src/serviceProjection/types.ts';
import { ServiceVersionArchive } from '../../src/ServiceVersionArchive/ServiceVersionArchive.ts';
import { serviceVersionArchiveNameUtils } from '../../src/ServiceVersionArchive/serviceVersionArchiveName.ts';
import type { IEvaluatedServiceCommand } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
import { serviceVersionChainNameUtils } from '../../src/ServiceVersionChain/serviceVersionChainName.ts';
import { serviceVersionRepoNameUtils } from '../../src/ServiceVersionRepo/serviceVersionRepoName.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import config, { system } from './system.ts';

const release = {
  systemId: getInstanceSystemId(),
  serviceName: 'reservations',
  serviceVersion: 1,
};
const actor = {
  ...release,
  actorName: 'operator',
  actorVersion: 1,
  identity: { userId: 'one' },
};
const actorFor = (actorName: string) =>
  env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(
      serviceActorVersionRepoNameUtils.makeName({ ...actor, actorName }),
    ),
  );
let history: ReturnType<typeof env.SERVICE_VERSION_CHAIN.getByName>;
const resources = makeDrizzleSchemaFromTable(reservation.table);
const projection = (repo: ReturnType<typeof actorFor>) =>
  runInDurableObject(repo, ({ db, schema }) => ({
    resources: db.select().from(resources).all(),
    head: db.select().from(schema.materializationHead).all(),
  }));
const cursors = () =>
  runInDurableObject(history, ({ db, schema }) => {
    const table = schema.actorVersionRepoFanoutSubscribers;
    return db.select().from(table).orderBy(table.actorName).all();
  });
const alarm = () =>
  runInDurableObject(history, (_, { storage }) => storage.getAlarm());

type IDelivery = Parameters<IServiceProjectionSubscriber['receive']>[0];
function interceptActorDelivery(
  handle: (
    actorName: string,
    delivery: IDelivery,
    receive: IServiceProjectionSubscriber['receive'],
  ) => ReturnType<IServiceProjectionSubscriber['receive']>,
) {
  const open =
    ServiceActorVersionRepo.prototype.actorVersionRepoFanoutSubscriber;
  vi.spyOn(
    ServiceActorVersionRepo.prototype,
    'actorVersionRepoFanoutSubscriber',
  ).mockImplementation(function (this: ServiceActorVersionRepo, source) {
    const subscriber = open.call(this, source);
    const receive = subscriber.receive.bind(subscriber);
    const prototype: Pick<IServiceProjectionSubscriber, 'receive'> =
      Object.getPrototypeOf(subscriber);
    vi.spyOn(prototype, 'receive').mockImplementation(delivery =>
      handle(this.key.actorName, delivery, receive),
    );
    return subscriber;
  });
}

beforeEach(async () => {
  await reset();
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  history = env.SERVICE_VERSION_CHAIN.getByName(
    Effect.runSync(serviceVersionChainNameUtils.makeName(release)),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

const agents = () =>
  runInDurableObject(history, ({ db, schema }) => {
    const table = schema.agentVersionRepoFanoutSubscribers;
    return db.select().from(table).orderBy(table.agentName).all();
  });
it('permanently retires only the exact Agent enrollment across eviction', async () => {
  const active = await agents();
  const old = { agentName: 'expired', agentVersion: 1 };
  const selected = { ...old, agentVersion: 2 };
  const other = { ...old, agentName: 'other' };
  const checkpoint = {
    caughtUpThrough: 121,
    dispositionChainHash: 'a'.repeat(64),
  };
  for (const agent of [old, selected, other]) {
    expect(
      (
        await history.enrollAgentFromImportedCheckpoint({
          ...agent,
          checkpoint,
        })
      ).result._tag,
    ).toBe('Success');
  }
  expect((await history.retireAgentSubscription(old)).result._tag).toBe(
    'Success',
  );
  await evictDurableObject(history);
  expect((await history.retireAgentSubscription(old)).result._tag).toBe(
    'Success',
  );
  expect(
    (await history.enrollAgentFromImportedCheckpoint({ ...old, checkpoint }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'fanout-subscriber-unavailable' },
  });
  expect(await agents()).toEqual([
    { ...selected, acknowledgedServiceIndex: 121 },
    { ...other, acknowledgedServiceIndex: 121 },
    ...active,
  ]);
});

it.each([{ agentVersion: 0 }, { agentName: '' }, { serviceVersion: 2 }])(
  'refuses a malformed Agent key %j before enrollment or retirement',
  async change => {
    const active = await agents();
    const agent = { agentName: 'expired', agentVersion: 1, ...change };
    expect(
      (
        await history.enrollAgentFromImportedCheckpoint({
          ...agent,
          checkpoint: {
            caughtUpThrough: 0,
            dispositionChainHash: genesisDispositionChainHash(),
          },
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'fanout-subscriber-index-invalid' },
    });
    expect((await history.retireAgentSubscription(agent)).result).toMatchObject(
      { _tag: 'Failure', failure: { code: 'repo-key-encode-failed' } },
    );
    expect(await agents()).toEqual(active);
    await runInDurableObject(history, ({ db, schema }) => {
      expect(db.select().from(schema.retiredAgentSubscriptions).all()).toEqual(
        [],
      );
    });
  },
);

it('restricts the Instance router to the bound release', async () => {
  const agent = { agentName: 'expired', agentVersion: 1 };
  const forged = { ...agent, serviceVersion: 2 };
  const page = { rows: [], lastIndex: 0 };
  await expect(
    async () =>
      await env.INSTANCE_ROUTER.deliverServiceAgentProjection(forged, page),
  ).rejects.toThrow('SchemaError');
  await expect(
    async () =>
      await env.INSTANCE_ROUTER.deliverAggregateAgentProjection(
        {
          ...agent,
          aggregateId: 'user',
        },
        page,
      ),
  ).rejects.toThrow('Expected a bound Aggregate release');
});

const enrollment = {
  actorName: 'operator',
  actorVersion: 1,
  identity: { userId: 'one' },
  checkpoint: { caughtUpThrough: 246, dispositionChainHash: 'a'.repeat(64) },
};
it.each([
  { actorName: 'system' },
  { actorName: 'unknown' },
  { actorVersion: 2 },
])('refuses an undeclared imported Actor %j', async change => {
  const { result } = await history.enrollActorFromImportedCheckpoint({
    ...enrollment,
    ...change,
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'actor-version-unsupported' },
  });
  expect(await cursors()).toEqual([]);
});
it.each([{ userId: 'one', employee: 'extra' }, {}, { employee: 'extra' }])(
  'refuses an invalid identity %j in both subscription paths without writing a cursor',
  async identity => {
    const imported = await history.enrollActorFromImportedCheckpoint({
      ...enrollment,
      identity,
    });
    expect(imported.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'actor-capability-mismatch' },
    });
    using fanout = await history.actorVersionRepoFanout;
    const subscribed = await fanout.subscribe({
      ...actor,
      identity,
      currentIndex: 0,
    });
    expect(subscribed.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'repo-key-encode-failed' },
    });
    expect(await cursors()).toEqual([]);
  },
);

it.each([
  { caughtUpThrough: -1 },
  { caughtUpThrough: 0.5 },
  { caughtUpThrough: Number.MAX_SAFE_INTEGER },
  { dispositionChainHash: 'a'.repeat(63) },
  { dispositionChainHash: 'x'.repeat(64) },
])('refuses an invalid imported checkpoint %j', async change => {
  const checkpoint = { ...enrollment.checkpoint, ...change };
  const { result } = await history.enrollActorFromImportedCheckpoint({
    ...enrollment,
    checkpoint,
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'fanout-subscriber-index-invalid' },
  });
  expect(await cursors()).toEqual([]);
});

it('enrolls an imported actor ahead of publication without advancing the published head', async () => {
  expect(
    (await history.enrollActorFromImportedCheckpoint(enrollment)).result._tag,
  ).toBe('Success');
  await runInDurableObject(history, instance => {
    const { actorVersionRepoFanoutSubscribers, historyHead } = instance.schema;
    expect(
      instance.db.select().from(actorVersionRepoFanoutSubscribers).all(),
    ).toMatchObject([
      { identityKey: '{"userId":"one"}', acknowledgedServiceIndex: 246 },
    ]);
    const head = instance.db.select().from(historyHead).get();
    expect(head?.serviceIndex).toBe(0);
  });
});

it('retains history while subscribers acknowledge independently and a committed projection reply is lost', async () => {
  const slow = actorFor('operator');
  const healthy = actorFor('auditor');
  for (const repo of [slow, healthy]) {
    await repo.getInitializationStatus();
    await runDurableObjectAlarm(repo);
    await expect
      .poll(async () => (await repo.getInitializationStatus()).result)
      .toMatchObject({ success: { status: 'ready' } });
  }
  const healthyReply = Promise.withResolvers<void>();
  let fault: 'before commit' | 'after commit' | null = 'before commit';
  const attempts: { actorName: string; delivery: IDelivery }[] = [];
  interceptActorDelivery(async (actorName, delivery, receive) => {
    attempts.push({ actorName, delivery });
    if (actorName === 'auditor') {
      await healthyReply.promise;
    } else if (fault === 'before commit') {
      throw new Error('Projection unavailable before commit');
    }
    const reply = await receive(delivery);
    if (
      actorName === 'operator' &&
      fault === 'after commit' &&
      reply.result._tag === 'Success'
    ) {
      throw new Error('Lost projection reply after durable commit');
    }
    return reply;
  });
  const outcome: IEvaluatedServiceCommand['outcome'] = {
    result: { _tag: 'Success', success: null },
    finalizedAt: new Date(1_000),
  };
  const command: IEvaluatedServiceCommand = {
    id: 'cmd_history_1',
    commandName: 'createReservation',
    contractVersion: 1,
    payload: '{"reservationId":"rsv_fanout","expiresAt":60000}',
    serviceName: 'reservations',
    serviceVersion: 1,
    serviceIndex: 1,
    kind: 'actor',
    actorName: 'system',
    actorVersion: 1,
    origin: 'system',
    outcome,
    dispositionChainHash: advanceDispositionChainHash({
      previousDispositionChainHash: genesisDispositionChainHash(),
      serviceIndex: 1,
      commandId: 'cmd_history_1',
      outcome,
    }),
    operations: [
      {
        operationName: 'create',
        operationIndex: 0,
        modelName: 'reservation',
        modelVersion: 1,
        resourceId: 'rsv_fanout',
        body: '{"attributes":{"expiresAt":60000}}',
      },
    ],
  };
  expect(
    (await history.appendEvaluatedCommands({ commands: [command] })).result
      ._tag,
  ).toBe('Success');
  await runDurableObjectAlarm(history);
  // A failed recipient must release uncovered callers even if a sibling is still in flight.
  try {
    await expect.poll(() => attempts.length).toBe(2);
    await expect(
      runInDurableObject(history, instance =>
        config.managedRuntime.runPromise(
          instance.actorVersionRepoFanout.drain(),
        ),
      ),
    ).rejects.toThrow('Projection unavailable before commit');
  } finally {
    healthyReply.resolve();
  }
  const held = [
    {
      actorName: 'auditor',
      identityKey: '{"userId":"one"}',
      acknowledgedServiceIndex: 1,
    },
    {
      actorName: 'operator',
      identityKey: '{"userId":"one"}',
      acknowledgedServiceIndex: 0,
    },
  ];
  await expect.poll(cursors).toEqual(held);
  expect(await projection(slow)).toMatchObject({
    resources: [],
    head: [
      { serviceIndex: 0, dispositionChainHash: genesisDispositionChainHash() },
    ],
  });
  const committed = await projection(healthy);
  expect(committed.resources).toMatchObject([
    { id: 'rsv_fanout', expiresAt: 60_000 },
  ]);
  expect(committed.head).toMatchObject([{ serviceIndex: 1 }]);
  const retained = { _tag: 'Success', success: command };
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
  ).toEqual(retained);

  await evictDurableObject(history);
  fault = 'after commit';
  await expect(
    runInDurableObject(history, instance =>
      config.managedRuntime.runPromise(instance.actorVersionRepoFanout.drain()),
    ),
  ).rejects.toThrow('Lost projection reply after durable commit');
  expect(await projection(slow)).toEqual(committed);
  expect(await cursors()).toEqual(held);
  expect(await alarm()).not.toBeNull();
  const attempted = attempts.length;
  await evictDurableObject(history);
  expect(await cursors()).toEqual(held);
  fault = null;
  await runDurableObjectAlarm(history);
  const caughtUp = held.map(row => ({ ...row, acknowledgedServiceIndex: 1 }));
  await expect.poll(cursors).toEqual(caughtUp);
  expect(attempts.length).toBeGreaterThan(attempted);
  expect(
    attempts
      .slice(attempted)
      .every(({ actorName }) => actorName === 'operator'),
  ).toBe(true);
  expect(attempts.map(attempt => attempt.delivery)).toEqual(
    attempts.map(() => ({ rows: [command], lastIndex: 1 })),
  );
  expect(await projection(slow)).toEqual(committed);
  using fanout = await history.actorVersionRepoFanout;
  expect(
    (await fanout.subscribe({ ...actor, currentIndex: 0 })).result._tag,
  ).toBe('Success');
  expect(await cursors()).toEqual(caughtUp);
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
  ).toEqual(retained);
  expect(
    (await history.appendEvaluatedCommands({ commands: [command] })).result
      ._tag,
  ).toBe('Success');
  expect(
    (
      await history.appendEvaluatedCommands({
        commands: [{ ...command, payload: '{"changed":true}' }],
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-evaluated-command-mismatch' },
  });
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
  ).toEqual(retained);
  await runInDurableObject(history, instance => instance.onAlarm());
  await expect.poll(alarm).toBeNull();
}, 20_000);

it('publishes full Archive pages across lost replies, eviction and range rollover', async () => {
  const slow = actorFor('operator');
  const late = actorFor('auditor');
  await slow.getInitializationStatus();
  await runDurableObjectAlarm(slow);
  await expect
    .poll(async () => (await slow.getInitializationStatus()).result)
    .toMatchObject({ success: { status: 'ready' } });
  const agent = env.SERVICE_AGENT_REPO.getByName(
    Effect.runSync(
      serviceAgentRepoMigratableDORepoConfig.nameUtils.makeName({
        systemId: release.systemId,
        serviceName: release.serviceName,
        agentName: 'projection-reader',
      }),
    ),
  );
  expect((await agent.initialize()).result._tag).toBe('Success');
  const commands: IEvaluatedServiceCommand[] = [];
  let previousDispositionChainHash = genesisDispositionChainHash();
  for (let serviceIndex = 1; serviceIndex <= 129; serviceIndex++) {
    const id = `cmd_history_${String(serviceIndex).padStart(3, '0')}` as const;
    const outcome: IEvaluatedServiceCommand['outcome'] = {
      result: { _tag: 'Success', success: null },
      finalizedAt: new Date(1_000),
    };
    const dispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash,
      serviceIndex,
      commandId: id,
      outcome,
    });
    commands.push({
      id,
      commandName: 'performReservationWork',
      contractVersion: 1,
      payload: '{"reservationId":"rsv_fanout","expiresAt":0,"mode":"noop"}',
      serviceName: 'reservations',
      serviceVersion: 1,
      serviceIndex,
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      outcome,
      dispositionChainHash,
      operations: [],
    });
    previousDispositionChainHash = dispositionChainHash;
  }
  const archiveFor = (firstServiceIndex: number) => {
    const key = { ...release, firstServiceIndex };
    const name = Effect.runSync(serviceVersionArchiveNameUtils.makeName(key));
    return env.SERVICE_VERSION_ARCHIVE.getByName(name);
  };
  const routes = () =>
    runInDurableObject(history, ({ db, schema }) => {
      const { archives } = schema;
      const query = db.select().from(archives);
      return query.orderBy(archives.firstServiceIndex).all();
    });
  let releaseArchive: (() => void) | undefined;
  let lostArchiveReply = false;
  const appendArchive = ServiceVersionArchive.prototype.appendEvaluatedCommands;
  const archiveSends = vi
    .spyOn(ServiceVersionArchive.prototype, 'appendEvaluatedCommands')
    .mockImplementation(async function (this: ServiceVersionArchive, props) {
      const first = props.commands[0]?.serviceIndex;
      if (first === 1) {
        const reply = await appendArchive.call(this, props);
        await new Promise<void>(resolve => {
          releaseArchive = resolve;
        });
        return reply;
      }
      if (
        this.key.firstServiceIndex === 1 &&
        first === 65 &&
        (props.commands.at(-1)?.serviceIndex ?? 0) > 65
      ) {
        if (!lostArchiveReply) {
          const prefix = await appendArchive.call(this, {
            commands: props.commands.slice(0, 1),
          });
          expect(prefix.result._tag).toBe('Success');
          lostArchiveReply = true;
          throw new Error('Lost Archive reply after command 65 committed');
        }
        return config.managedRuntime.runPromise(
          makeWorkerRpcEnvelope(
            Effect.fail(
              makeZerospinError({
                code: 'service-version-archive-full',
                extra: { lastServiceIndex: 65 },
              }),
            ),
          ),
        );
      }
      return appendArchive.call(this, props);
    });
  const attempts: { actorName: string; delivery: IDelivery }[] = [];
  interceptActorDelivery((actorName, delivery, receive) => {
    attempts.push({ actorName, delivery });
    return receive(delivery);
  });
  const checkAppend = async (
    rows: readonly IEvaluatedServiceCommand[],
    code: string,
  ) => {
    const reply = await history.appendEvaluatedCommands({ commands: rows });
    expect(reply.result).toMatchObject({ _tag: 'Failure', failure: { code } });
  };
  const oversized = commands.slice(0, 65);
  await checkAppend(oversized, 'service-evaluated-command-batch-too-large');
  const gap = [commands[0]!, commands[2]!];
  await checkAppend(gap, 'service-execution-history-gap');
  const bad = { ...commands[1]!, dispositionChainHash: '0'.repeat(64) };
  await checkAppend([commands[0]!, bad], 'service-evaluated-command-invalid');
  expect(archiveSends).not.toHaveBeenCalled();
  const firstPage = history.appendEvaluatedCommands({
    commands: commands.slice(0, 64),
  });
  try {
    await expect.poll(() => releaseArchive !== undefined).toBe(true);
    const page = await history.getEvaluatedCommandPage({ afterIndex: 0 });
    expect(page.result).toMatchObject({ success: { rows: [], lastIndex: 0 } });
    const point = await history.getEvaluatedCommand({ serviceIndex: 64 });
    expect(point.result).toEqual({ _tag: 'Success', success: null });
    expect(await cursors()).toMatchObject([{ acknowledgedServiceIndex: 0 }]);
    expect(await agents()).toMatchObject([{ acknowledgedServiceIndex: 0 }]);
    expect(attempts).toEqual([]);
  } finally {
    await runInDurableObject(archiveFor(1), () => releaseArchive?.());
  }
  expect((await firstPage).result._tag).toBe('Success');
  const secondPage = { commands: commands.slice(64, 128) };
  const interrupted = await history.appendEvaluatedCommands(secondPage);
  expect(interrupted.result._tag).toBe('Failure');
  expect(lostArchiveReply).toBe(true);
  expect(await routes()).toEqual([{ firstServiceIndex: 1 }]);
  await evictDurableObject(history);
  await evictDurableObject(archiveFor(1));
  const prior = await history.getEvaluatedCommandPage({ afterIndex: 63 });
  expect(prior.result).toMatchObject({
    success: { rows: [commands[63]], lastIndex: 64 },
  });
  const unpublished = await history.getInputCheckpoint({ serviceIndex: 65 });
  expect(unpublished.result).toEqual({ _tag: 'Success', success: null });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const reply = await history.appendEvaluatedCommands(secondPage);
    expect(reply.result._tag).toBe('Success');
  }
  expect(archiveSends).toHaveBeenCalledTimes(5);
  await checkAppend(
    [{ ...commands[64]!, payload: '{}' }, commands[128]!],
    'service-evaluated-command-mismatch',
  );
  expect(archiveSends).toHaveBeenCalledTimes(5);
  for (const [afterIndex, maxIndex, rows] of [
    [64, 128, commands.slice(64, 65)],
    [65, 67, commands.slice(65, 67)],
    [65, 129, commands.slice(65, 128)],
  ] as const) {
    const bounds = { afterIndex, maxIndex };
    const page = await history.getEvaluatedCommandPage(bounds);
    expect(page.result).toEqual({
      _tag: 'Success',
      success: { rows, lastIndex: 128 },
    });
  }
  await runDurableObjectAlarm(history);
  await expect.poll(agents).toMatchObject([{ acknowledgedServiceIndex: 128 }]);
  await expect.poll(cursors).toMatchObject([{ acknowledgedServiceIndex: 128 }]);
  // This fanout scenario supplies evaluated commands directly. Its imported
  // page must describe the same no-op prefix as those 128 publications.
  const checkpoint = {
    caughtUpThrough: 128,
    dispositionChainHash: commands[127]!.dispositionChainHash,
  };
  const owner = env.SERVICE_VERSION_REPO.getByName(
    Effect.runSync(serviceVersionRepoNameUtils.makeName(release)),
  );
  await runInDurableObject(owner, instance => {
    const prototype: Pick<typeof instance, 'readPage'> =
      Object.getPrototypeOf(instance);
    vi.spyOn(prototype, 'readPage').mockImplementation(() =>
      config.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(Effect.succeed({ rows: [], checkpoint })),
      ),
    );
  });
  const enroll =
    ServiceVersionChain.prototype.enrollActorFromImportedCheckpoint;
  let appendedDuringEnrollment = false;
  vi.spyOn(
    ServiceVersionChain.prototype,
    'enrollActorFromImportedCheckpoint',
  ).mockImplementation(async function (this: ServiceVersionChain, props) {
    if (props.actorName === 'auditor' && !appendedDuringEnrollment) {
      appendedDuringEnrollment = true;
      const suffix = commands.slice(128);
      const reply = await this.appendEvaluatedCommands({ commands: suffix });
      expect(reply.result._tag).toBe('Success');
    }
    return enroll.call(this, props);
  });
  await late.getInitializationStatus();
  await runDurableObjectAlarm(late);
  await expect
    .poll(async () => (await late.getInitializationStatus()).result)
    .toMatchObject({ success: { status: 'ready' } });
  await runInDurableObject(history, instance =>
    config.managedRuntime.runPromise(instance.actorVersionRepoFanout.drain()),
  );
  expect(appendedDuringEnrollment).toBe(true);
  expect((await projection(late)).head).toMatchObject([{ serviceIndex: 129 }]);
  expect(
    attempts
      .filter(attempt => attempt.actorName === 'auditor')
      .map(attempt => attempt.delivery),
  ).toEqual([{ rows: commands.slice(128), lastIndex: 129 }]);
  expect(
    (
      await history.enrollActorFromImportedCheckpoint({
        actorName: 'auditor',
        identity: { userId: 'one' },
        actorVersion: 1,
        checkpoint,
      })
    ).result._tag,
  ).toBe('Success');
  expect(await cursors()).toMatchObject([
    { actorName: 'auditor', acknowledgedServiceIndex: 129 },
    { actorName: 'operator', acknowledgedServiceIndex: 129 },
  ]);
  await evictDurableObject(history);
  await runDurableObjectAlarm(history);
  expect(await routes()).toEqual([
    { firstServiceIndex: 1 },
    { firstServiceIndex: 66 },
  ]);
  for (const serviceIndex of [65, 66]) {
    expect(
      (await history.getEvaluatedCommand({ serviceIndex })).result,
    ).toEqual({ _tag: 'Success', success: commands[serviceIndex - 1] });
  }
  await evictDurableObject(history);
  expect((await history.getInputCheckpoint()).result).toEqual({
    _tag: 'Success',
    success: {
      serviceIndex: 129,
      id: commands[128]!.id,
      dispositionChainHash: commands[128]!.dispositionChainHash,
    },
  });
  await runInDurableObject(history, async (instance, { storage }) => {
    await instance.onAlarm();
    expect(await storage.getAlarm()).toBeNull();
  });
  await runInDurableObject(archiveFor(66), (_, { storage }) => {
    storage.sql.exec('DELETE FROM commands WHERE serviceIndex = 66');
  });
  const missing = await history.getEvaluatedCommand({ serviceIndex: 66 });
  expect(missing.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-version-archive-history-missing' },
  });
}, 20_000);
