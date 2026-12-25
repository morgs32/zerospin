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
  projection: {},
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
const pending = () =>
  runInDurableObject(history, ({ db, schema }) =>
    db.select().from(schema.commands).all(),
  );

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
  projection: {},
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
it('refuses private-only fields in both subscription paths without writing a cursor', async () => {
  const projection = { employee: 'extra' };
  const imported = await history.enrollActorFromImportedCheckpoint({
    ...enrollment,
    projection,
  });
  expect(imported.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'actor-capability-mismatch' },
  });
  using fanout = await history.actorVersionRepoFanout;
  const subscribed = await fanout.subscribe({
    ...actor,
    projection,
    currentIndex: 0,
  });
  expect(subscribed.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'repo-key-encode-failed' },
  });
  expect(await cursors()).toEqual([]);
});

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

it('enrolls an imported actor ahead of publication without advancing Archive retention', async () => {
  expect(
    (await history.enrollActorFromImportedCheckpoint(enrollment)).result._tag,
  ).toBe('Success');
  await runInDurableObject(history, instance => {
    const { actorVersionRepoFanoutSubscribers, archiveFanoutSubscribers } =
      instance.schema;
    expect(
      instance.db.select().from(actorVersionRepoFanoutSubscribers).all(),
    ).toMatchObject([{ projectionKey: '{}', acknowledgedServiceIndex: 246 }]);
    expect(
      instance.db.select().from(archiveFanoutSubscribers).get()
        ?.acknowledgedServiceIndex,
    ).toBe(0);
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
    { actorName: 'auditor', projectionKey: '{}', acknowledgedServiceIndex: 1 },
    { actorName: 'operator', projectionKey: '{}', acknowledgedServiceIndex: 0 },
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
  await runInDurableObject(history, instance =>
    config.managedRuntime.runPromise(instance.archiveFanout.drain()),
  );
  expect(await pending()).toEqual([]);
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
  expect(await pending()).toEqual([]);
  await runInDurableObject(history, instance => instance.onAlarm());
  await expect.poll(alarm).toBeNull();
}, 20_000);

it('recovers Archive delivery independently of a held Actor and catches up during enrollment', async () => {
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
  for (let serviceIndex = 1; serviceIndex <= 67; serviceIndex++) {
    const id = `cmd_history_${serviceIndex}` as const;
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
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
  let releaseArchive: (() => void) | undefined;
  let blockArchive = true;
  let lostArchiveReplies = 0;
  const appendArchive = ServiceVersionArchive.prototype.appendEvaluatedCommands;
  const archiveSends = vi
    .spyOn(ServiceVersionArchive.prototype, 'appendEvaluatedCommands')
    .mockImplementation(async function (this: ServiceVersionArchive, props) {
      if (blockArchive && this.key.firstServiceIndex === 1) {
        await new Promise<void>(resolve => {
          releaseArchive = resolve;
        });
      }
      if (
        this.key.firstServiceIndex === 1 &&
        (props.commands.at(-1)?.serviceIndex ?? 0) >= 66
      ) {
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
      const reply = await appendArchive.call(this, props);
      if (
        this.key.firstServiceIndex === 1 &&
        props.commands.some(command => command.serviceIndex === 65) &&
        lostArchiveReplies === 0 &&
        reply.result._tag === 'Success'
      ) {
        lostArchiveReplies += 1;
        throw new Error('Lost Archive reply after command 65 committed');
      }
      return reply;
    });
  const attempts: { actorName: string; delivery: IDelivery }[] = [];
  let releaseReply: (() => void) | undefined;
  interceptActorDelivery(async (actorName, delivery, receive) => {
    attempts.push({ actorName, delivery });
    const reply = await receive(delivery);
    if (actorName === 'operator' && delivery.rows.at(-1)?.serviceIndex === 10) {
      await new Promise<void>(resolve => {
        releaseReply = resolve;
      });
    }
    return reply;
  });
  const firstPage = await history.appendEvaluatedCommands({
    commands: commands.slice(0, 10),
  });
  expect(firstPage.result._tag).toBe('Success');
  await evictDurableObject(history);
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 10 })).result,
  ).toMatchObject({ success: commands[9] });
  expect(archiveSends).not.toHaveBeenCalled();
  expect(await runDurableObjectAlarm(history)).toBe(true);
  await expect
    .poll(() => releaseReply !== undefined && releaseArchive !== undefined)
    .toBe(true);
  expect(
    await runInDurableObject(history, ({ archiveFanout, db, schema }) => ({
      canSubscribe: 'subscribe' in archiveFanout,
      archivedThrough: db.select().from(schema.archiveFanoutSubscribers).get()
        ?.acknowledgedServiceIndex,
    })),
  ).toEqual({ canSubscribe: false, archivedThrough: 0 });
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
  ).toEqual({
    _tag: 'Success',
    success: commands[0],
  });
  const next = await history.appendEvaluatedCommands({
    commands: commands.slice(10, 11),
  });
  expect(next.result._tag).toBe('Success');
  expect(await runDurableObjectAlarm(history)).toBe(true);
  await expect
    .poll(agents)
    .toMatchObject([
      { agentName: 'projection-reader', acknowledgedServiceIndex: 11 },
    ]);
  expect(archiveSends).toHaveBeenCalledTimes(1);
  expect(attempts).toHaveLength(1);
  const fill = await history.appendEvaluatedCommands({
    commands: commands.slice(11, 64),
  });
  expect(fill.result._tag).toBe('Success');
  const overflow = { commands: commands.slice(64, 65) };
  expect(
    (await history.appendEvaluatedCommands(overflow)).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-version-archive-backlog-full' },
  });
  expect(
    (await history.appendEvaluatedCommands({ commands: commands.slice(0, 1) }))
      .result._tag,
  ).toBe('Success');
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.historyHead).all(),
    ),
  ).toMatchObject([{ serviceIndex: 64 }]);
  blockArchive = false;
  await runInDurableObject(
    env.SERVICE_VERSION_ARCHIVE.getByName(
      Effect.runSync(
        serviceVersionArchiveNameUtils.makeName({
          ...release,
          firstServiceIndex: 1,
        }),
      ),
    ),
    () => releaseArchive?.(),
  );
  // The Archive must drain the suffix without another alarm while the Actor waits.
  await expect
    .poll(() =>
      runInDurableObject(
        history,
        ({ db, schema }) =>
          db.select().from(schema.archiveFanoutSubscribers).get()
            ?.acknowledgedServiceIndex,
      ),
    )
    .toBe(64);
  expect(attempts.map(attempt => attempt.delivery.rows.length)).toEqual([10]);
  expect((await projection(slow)).head).toMatchObject([{ serviceIndex: 10 }]);
  expect(await cursors()).toMatchObject([{ acknowledgedServiceIndex: 0 }]);
  {
    using fanout = await history.actorVersionRepoFanout;
    expect(
      (await fanout.subscribe({ ...actor, currentIndex: 10 })).result._tag,
    ).toBe('Success');
  }
  expect(await cursors()).toMatchObject([{ acknowledgedServiceIndex: 10 }]);
  const retry = await history.appendEvaluatedCommands(overflow);
  expect(retry.result._tag).toBe('Success');
  await runDurableObjectAlarm(history);
  await expect.poll(() => lostArchiveReplies).toBe(1);
  const rollover = await history.appendEvaluatedCommands({
    commands: commands.slice(65, 66),
  });
  expect(rollover.result._tag).toBe('Success');
  vi.mocked(Date.now).mockRestore();
  await runInDurableObject(slow, () => releaseReply?.());
  await runInDurableObject(history, instance =>
    config.managedRuntime.runPromise(instance.actorVersionRepoFanout.drain()),
  );
  expect(
    attempts.flatMap(attempt =>
      attempt.delivery.rows.map(row => row.serviceIndex),
    ),
  ).toEqual(Array.from({ length: 66 }, (_, index) => index + 1));
  expect(attempts[0]?.delivery.lastIndex).toBe(10);
  expect(
    attempts.slice(1).every(attempt => attempt.delivery.lastIndex === 66),
  ).toBe(true);
  expect(attempts.every(attempt => attempt.delivery.rows.length <= 64)).toBe(
    true,
  );
  expect((await projection(slow)).head).toMatchObject([{ serviceIndex: 66 }]);
  // This fanout scenario supplies evaluated commands directly. Its imported
  // page must describe the same no-op prefix as those 66 publications.
  const checkpoint = {
    caughtUpThrough: 66,
    dispositionChainHash: commands[65]!.dispositionChainHash,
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
      expect(
        (await this.appendEvaluatedCommands({ commands: commands.slice(66) }))
          .result._tag,
      ).toBe('Success');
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
  expect((await projection(late)).head).toMatchObject([{ serviceIndex: 67 }]);
  expect(
    attempts
      .filter(attempt => attempt.actorName === 'auditor')
      .map(attempt => attempt.delivery),
  ).toEqual([{ rows: commands.slice(66), lastIndex: 67 }]);
  expect(
    (
      await history.enrollActorFromImportedCheckpoint({
        actorName: 'auditor',
        projection: {},
        actorVersion: 1,
        checkpoint,
      })
    ).result._tag,
  ).toBe('Success');
  expect(await cursors()).toMatchObject([
    { actorName: 'auditor', acknowledgedServiceIndex: 67 },
    { actorName: 'operator', acknowledgedServiceIndex: 67 },
  ]);
  await evictDurableObject(history);
  await runDurableObjectAlarm(history);
  await expect.poll(pending).toEqual([]);
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.archives).all(),
    ),
  ).toEqual([{ firstServiceIndex: 1 }, { firstServiceIndex: 66 }]);
  for (const serviceIndex of [65, 66]) {
    expect(
      (await history.getEvaluatedCommand({ serviceIndex })).result,
    ).toEqual({ _tag: 'Success', success: commands[serviceIndex - 1] });
  }
  await evictDurableObject(history);
  expect((await history.getInputCheckpoint()).result).toEqual({
    _tag: 'Success',
    success: {
      serviceIndex: 67,
      id: commands[66]!.id,
      dispositionChainHash: commands[66]!.dispositionChainHash,
    },
  });
  await runInDurableObject(history, async (instance, { storage }) => {
    await instance.onAlarm();
    expect(await storage.getAlarm()).toBeNull();
  });
}, 20_000);
