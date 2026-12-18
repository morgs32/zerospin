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
import * as Exit from 'effect/Exit';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import type { IServiceProjectionSubscriber } from '../../src/serviceProjection/types.ts';
import { ServiceVersionArchive } from '../../src/ServiceVersionArchive/ServiceVersionArchive.ts';
import type { IEvaluatedServiceCommand } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import config, { system } from './system.ts';

beforeEach(async () => {
  await reset();
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await reset();
});

it('permanently retires only the exact Agent enrollment across eviction', async () => {
  const history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${getInstanceSystemId()}/reservations/1`,
  );
  const old = { agentName: 'expired', agentVersion: 1 };
  const selected = { ...old, agentVersion: 2 };
  const checkpoint = {
    caughtUpThrough: 121,
    dispositionChainHash: 'a'.repeat(64),
  };
  for (const agent of [old, selected]) {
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
  await runInDurableObject(history, ({ db, schema }) => {
    expect(
      db
        .select()
        .from(schema.agentVersionRepoFanoutSubscribers)
        .all()
        .filter(row => row.agentName === old.agentName),
    ).toEqual([{ ...selected, acknowledgedServiceIndex: 121 }]);
  });
});

it('restricts the Instance router to the bound release', async () => {
  const agent = { agentName: 'expired', agentVersion: 1 };
  const forged = { ...agent, serviceVersion: 2 };
  await expect(
    async () => await env.INSTANCE_ROUTER.openServiceAgentProjection(forged),
  ).rejects.toThrow('SchemaError');
  await expect(
    async () =>
      await env.INSTANCE_ROUTER.openAggregateAgentProjection({
        ...agent,
        aggregateId: 'user',
      }),
  ).rejects.toThrow('Expected a bound Aggregate release');
});

it('enrolls an imported actor ahead of publication without advancing Archive retention', async () => {
  const history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${getInstanceSystemId()}/reservations/1`,
  );
  const enrollment = {
    actorName: 'operator',
    actorVersion: 1,
    userId: 'imported',
    checkpoint: { caughtUpThrough: 246, dispositionChainHash: 'a'.repeat(64) },
  };
  expect(
    (await history.enrollActorFromImportedCheckpoint(enrollment)).result._tag,
  ).toBe('Success');
  await runInDurableObject(history, instance => {
    const { actorVersionRepoFanoutSubscribers, archiveFanoutSubscribers } =
      instance.schema;
    expect(
      instance.db.select().from(actorVersionRepoFanoutSubscribers).all(),
    ).toMatchObject([{ userId: 'imported', acknowledgedServiceIndex: 246 }]);
    expect(
      instance.db.select().from(archiveFanoutSubscribers).get()
        ?.acknowledgedServiceIndex,
    ).toBe(0);
  });
});

it('retains history while subscribers acknowledge independently and a committed projection reply is lost', async () => {
  const key = {
    systemId: getInstanceSystemId(),
    serviceName: 'reservations',
    serviceVersion: 1,
  };
  const actor = { ...key, actorName: 'operator', actorVersion: 1 };
  let history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${getInstanceSystemId()}/reservations/1`,
  );
  const slow = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(
      serviceActorVersionRepoNameUtils.makeName({
        ...actor,
        userId: 'slow',
      }),
    ),
  );
  const healthy = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(
      serviceActorVersionRepoNameUtils.makeName({
        ...actor,
        userId: 'healthy',
      }),
    ),
  );
  await slow.getInitializationStatus();
  await runDurableObjectAlarm(slow);
  await expect
    .poll(async () => (await slow.getInitializationStatus()).result)
    .toMatchObject({ success: { status: 'ready' } });
  await healthy.getInitializationStatus();
  await runDurableObjectAlarm(healthy);
  await expect
    .poll(async () => (await healthy.getInitializationStatus()).result)
    .toMatchObject({ success: { status: 'ready' } });
  const resources = makeDrizzleSchemaFromTable(reservation.table);
  const healthyReply = Promise.withResolvers<void>();
  let fault: 'before commit' | 'after commit' | null = 'before commit';
  const attempts: {
    userId: string;
    delivery: Parameters<IServiceProjectionSubscriber['receive']>[0];
  }[] = [];
  const subscribe =
    ServiceActorVersionRepo.prototype.actorVersionRepoFanoutSubscriber;
  vi.spyOn(
    ServiceActorVersionRepo.prototype,
    'actorVersionRepoFanoutSubscriber',
  ).mockImplementation(function (this: ServiceActorVersionRepo, sourceKey) {
    const subscriber = subscribe.call(this, sourceKey);
    const receive = subscriber.receive;
    const userId = this.key.userId;
    const subscriberPrototype: Pick<IServiceProjectionSubscriber, 'receive'> =
      Object.getPrototypeOf(subscriber);
    vi.spyOn(subscriberPrototype, 'receive').mockImplementation(
      async (delivery: Parameters<typeof receive>[0]) => {
        attempts.push({ userId, delivery });
        if (userId === 'healthy') await healthyReply.promise;
        if (userId === 'slow' && fault === 'before commit') {
          throw new Error('Projection unavailable before commit');
        }
        const reply = await receive.call(subscriber, delivery);
        if (
          userId === 'slow' &&
          fault === 'after commit' &&
          reply.result._tag === 'Success'
        ) {
          throw new Error('Lost projection reply after durable commit');
        }
        return reply;
      },
    );
    return subscriber;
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
    kind: 'system',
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
    const failed = await runInDurableObject(history, instance =>
      config.managedRuntime.runPromiseExit(
        instance.actorVersionRepoFanout.drain(),
      ),
    );
    expect(Exit.isFailure(failed)).toBe(true);
  } finally {
    healthyReply.resolve();
  }
  await expect
    .poll(() =>
      runInDurableObject(
        history,
        ({ db, schema }) =>
          db
            .select()
            .from(schema.actorVersionRepoFanoutSubscribers)
            .orderBy(schema.actorVersionRepoFanoutSubscribers.userId)
            .get()?.acknowledgedServiceIndex,
      ),
    )
    .toBe(1);
  expect(
    await runInDurableObject(slow, ({ db, schema }) => ({
      resources: db.select().from(resources).all(),
      head: db.select().from(schema.materializationHead).all(),
    })),
  ).toMatchObject({
    resources: [],
    head: [
      { serviceIndex: 0, dispositionChainHash: genesisDispositionChainHash() },
    ],
  });
  const committed = await runInDurableObject(healthy, ({ db, schema }) => ({
    resources: db.select().from(resources).all(),
    head: db.select().from(schema.materializationHead).all(),
  }));
  expect(committed.resources).toMatchObject([
    { id: 'rsv_fanout', expiresAt: 60_000 },
  ]);
  expect(committed.head).toMatchObject([{ serviceIndex: 1 }]);
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db
        .select()
        .from(schema.actorVersionRepoFanoutSubscribers)
        .orderBy(schema.actorVersionRepoFanoutSubscribers.userId)
        .all(),
    ),
  ).toEqual([
    {
      actorName: 'operator',
      userId: 'healthy',
      acknowledgedServiceIndex: 1,
    },
    { actorName: 'operator', userId: 'slow', acknowledgedServiceIndex: 0 },
  ]);
  await runInDurableObject(history, instance =>
    config.managedRuntime.runPromise(instance.archiveFanout.drain()),
  );
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.commands).all(),
    ),
  ).toEqual([]);
  const retained = (await history.getEvaluatedCommand({ serviceIndex: 1 }))
    .result;
  await evictDurableObject(history);
  history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${getInstanceSystemId()}/reservations/1`,
  );
  fault = 'after commit';
  expect(
    Exit.isFailure(
      await runInDurableObject(history, instance =>
        config.managedRuntime.runPromise(
          instance.actorVersionRepoFanout.drain().pipe(Effect.exit),
        ),
      ),
    ),
  ).toBe(true);
  expect(
    await runInDurableObject(slow, ({ db, schema }) => ({
      resources: db.select().from(resources).all(),
      head: db.select().from(schema.materializationHead).all(),
    })),
  ).toEqual(committed);
  expect(
    await runInDurableObject(history, async ({ db, schema }, { storage }) => ({
      cursors: db
        .select()
        .from(schema.actorVersionRepoFanoutSubscribers)
        .orderBy(schema.actorVersionRepoFanoutSubscribers.userId)
        .all(),
      alarm: await storage.getAlarm(),
    })),
  ).toMatchObject({
    cursors: [{ acknowledgedServiceIndex: 1 }, { acknowledgedServiceIndex: 0 }],
    alarm: expect.any(Number),
  });
  const slowAttempts = attempts.filter(
    attempt => attempt.userId === 'slow',
  ).length;
  const healthyAttempts = attempts.filter(
    attempt => attempt.userId === 'healthy',
  ).length;
  await evictDurableObject(history);
  history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${getInstanceSystemId()}/reservations/1`,
  );
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db
        .select()
        .from(schema.actorVersionRepoFanoutSubscribers)
        .orderBy(schema.actorVersionRepoFanoutSubscribers.userId)
        .all(),
    ),
  ).toMatchObject([
    { acknowledgedServiceIndex: 1 },
    { acknowledgedServiceIndex: 0 },
  ]);
  fault = null;
  await runDurableObjectAlarm(history);
  await expect
    .poll(() =>
      runInDurableObject(history, ({ db, schema }) =>
        db
          .select()
          .from(schema.actorVersionRepoFanoutSubscribers)
          .orderBy(schema.actorVersionRepoFanoutSubscribers.userId)
          .all(),
      ),
    )
    .toMatchObject([
      { acknowledgedServiceIndex: 1 },
      { acknowledgedServiceIndex: 1 },
    ]);
  expect(
    attempts.filter(attempt => attempt.userId === 'slow').length,
  ).toBeGreaterThan(slowAttempts);
  expect(attempts.filter(attempt => attempt.userId === 'healthy')).toHaveLength(
    healthyAttempts,
  );
  expect(attempts.map(attempt => attempt.delivery)).toEqual(
    attempts.map(() => ({ rows: [command], lastIndex: 1 })),
  );
  expect(
    await runInDurableObject(slow, ({ db, schema }) => ({
      resources: db.select().from(resources).all(),
      head: db.select().from(schema.materializationHead).all(),
    })),
  ).toEqual(committed);
  expect(
    (
      await runInDurableObject(history, instance =>
        instance.actorVersionRepoFanout.subscribe({
          ...actor,
          userId: 'slow',
          currentIndex: 0,
        }),
      )
    ).result._tag,
  ).toBe('Success');
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db
        .select()
        .from(schema.actorVersionRepoFanoutSubscribers)
        .orderBy(schema.actorVersionRepoFanoutSubscribers.userId)
        .all(),
    ),
  ).toMatchObject([
    { acknowledgedServiceIndex: 1 },
    { acknowledgedServiceIndex: 1 },
  ]);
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
  await runInDurableObject(history, instance => instance.onAlarm());
  await expect
    .poll(() =>
      runInDurableObject(history, (_, { storage }) => storage.getAlarm()),
    )
    .toBeNull();
}, 20_000);

it('recovers Archive delivery independently of a held Actor and catches up during enrollment', async () => {
  const key = {
    systemId: getInstanceSystemId(),
    serviceName: 'reservations',
    serviceVersion: 1,
  };
  const actor = { ...key, actorName: 'operator', actorVersion: 1 };
  const history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${getInstanceSystemId()}/reservations/1`,
  );
  const slow = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(
      serviceActorVersionRepoNameUtils.makeName({
        ...actor,
        userId: 'slow',
      }),
    ),
  );
  const late = env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(
      serviceActorVersionRepoNameUtils.makeName({
        ...actor,
        userId: 'late',
      }),
    ),
  );
  await slow.getInitializationStatus();
  await runDurableObjectAlarm(slow);
  await expect
    .poll(async () => (await slow.getInitializationStatus()).result)
    .toMatchObject({ success: { status: 'ready' } });
  const agent = env.SERVICE_AGENT_VERSION_REPO.getByName(
    `sagr_${getInstanceSystemId()}/reservations/1/projection-reader/1`,
  );
  expect((await agent.finishEnrollment()).result._tag).toBe('Success');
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
      kind: 'system',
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
  const attempts: {
    userId: string;
    delivery: Parameters<IServiceProjectionSubscriber['receive']>[0];
  }[] = [];
  let releaseReply: (() => void) | undefined;
  const subscribe =
    ServiceActorVersionRepo.prototype.actorVersionRepoFanoutSubscriber;
  vi.spyOn(
    ServiceActorVersionRepo.prototype,
    'actorVersionRepoFanoutSubscriber',
  ).mockImplementation(function (this: ServiceActorVersionRepo, sourceKey) {
    const subscriber = subscribe.call(this, sourceKey);
    const receive = subscriber.receive;
    const userId = this.key.userId;
    const subscriberPrototype: Pick<IServiceProjectionSubscriber, 'receive'> =
      Object.getPrototypeOf(subscriber);
    vi.spyOn(subscriberPrototype, 'receive').mockImplementation(
      async (delivery: Parameters<typeof receive>[0]) => {
        attempts.push({ userId, delivery });
        const reply = await receive.call(subscriber, delivery);
        if (userId === 'slow' && delivery.rows.at(-1)?.serviceIndex === 10) {
          await new Promise<void>(resolve => {
            releaseReply = resolve;
          });
        }
        return reply;
      },
    );
    return subscriber;
  });
  expect(
    (
      await history.appendEvaluatedCommands({
        commands: commands.slice(0, 10),
      })
    ).result._tag,
  ).toBe('Success');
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
  expect(
    (
      await history.appendEvaluatedCommands({
        commands: commands.slice(10, 11),
      })
    ).result._tag,
  ).toBe('Success');
  expect(await runDurableObjectAlarm(history)).toBe(true);
  await expect
    .poll(() =>
      runInDurableObject(
        history,
        ({ db, schema }) =>
          db.select().from(schema.agentVersionRepoFanoutSubscribers).get()
            ?.acknowledgedServiceIndex,
      ),
    )
    .toBe(11);
  expect(archiveSends).toHaveBeenCalledTimes(1);
  expect(attempts).toHaveLength(1);
  expect(
    (
      await history.appendEvaluatedCommands({
        commands: commands.slice(11, 64),
      })
    ).result._tag,
  ).toBe('Success');
  expect(
    (
      await history.appendEvaluatedCommands({
        commands: commands.slice(64, 65),
      })
    ).result,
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
      `sva_${getInstanceSystemId()}/reservations/1/1`,
    ),
    () => releaseArchive?.(),
  );
  // Releasing 10 must deliver the newer suffix without another alarm.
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
  expect(
    await runInDurableObject(slow, ({ db, schema }) =>
      db.select().from(schema.materializationHead).all(),
    ),
  ).toMatchObject([{ serviceIndex: 10 }]);
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.actorVersionRepoFanoutSubscribers).all(),
    ),
  ).toMatchObject([{ acknowledgedServiceIndex: 0 }]);
  expect(
    (
      await runInDurableObject(history, instance =>
        instance.actorVersionRepoFanout.subscribe({
          ...actor,
          userId: 'slow',
          currentIndex: 10,
        }),
      )
    ).result._tag,
  ).toBe('Success');
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.actorVersionRepoFanoutSubscribers).all(),
    ),
  ).toMatchObject([{ acknowledgedServiceIndex: 10 }]);
  expect(
    (
      await history.appendEvaluatedCommands({
        commands: commands.slice(64, 65),
      })
    ).result._tag,
  ).toBe('Success');
  await runDurableObjectAlarm(history);
  await expect.poll(() => lostArchiveReplies).toBe(1);
  expect(
    (
      await history.appendEvaluatedCommands({
        commands: commands.slice(65, 66),
      })
    ).result._tag,
  ).toBe('Success');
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
  expect(
    await runInDurableObject(slow, ({ db, schema }) =>
      db.select().from(schema.materializationHead).all(),
    ),
  ).toMatchObject([{ serviceIndex: 66 }]);
  // This fanout scenario supplies evaluated commands directly. Its imported
  // page must describe the same no-op prefix as those 66 publications.
  const owner = env.SERVICE_VERSION_REPO.getByName(
    `svr_${getInstanceSystemId()}/reservations/1`,
  );
  await runInDurableObject(owner, instance => {
    const prototype: Pick<typeof instance, 'readPage'> =
      Object.getPrototypeOf(instance);
    vi.spyOn(prototype, 'readPage').mockImplementation(() =>
      config.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(
          Effect.succeed({
            rows: [],
            checkpoint: {
              caughtUpThrough: 66,
              dispositionChainHash: commands[65]!.dispositionChainHash,
            },
          }),
        ),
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
    if (props.userId === 'late' && !appendedDuringEnrollment) {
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
  expect(
    await runInDurableObject(late, ({ db, schema }) =>
      db.select().from(schema.materializationHead).all(),
    ),
  ).toMatchObject([{ serviceIndex: 67 }]);
  expect(
    attempts
      .filter(attempt => attempt.userId === 'late')
      .map(attempt => attempt.delivery),
  ).toEqual([{ rows: commands.slice(66), lastIndex: 67 }]);
  expect(
    (
      await history.enrollActorFromImportedCheckpoint({
        actorName: 'operator',
        userId: 'late',
        actorVersion: 1,
        checkpoint: {
          caughtUpThrough: 66,
          dispositionChainHash: commands[65]!.dispositionChainHash,
        },
      })
    ).result._tag,
  ).toBe('Success');
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db
        .select()
        .from(schema.actorVersionRepoFanoutSubscribers)
        .orderBy(schema.actorVersionRepoFanoutSubscribers.userId)
        .all(),
    ),
  ).toMatchObject([
    { userId: 'late', acknowledgedServiceIndex: 67 },
    { userId: 'slow', acknowledgedServiceIndex: 67 },
  ]);
  await evictDurableObject(history);
  await runDurableObjectAlarm(history);
  await expect
    .poll(() =>
      runInDurableObject(history, ({ db, schema }) =>
        db.select().from(schema.commands).all(),
      ),
    )
    .toEqual([]);
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.archives).all(),
    ),
  ).toEqual([{ firstServiceIndex: 1 }, { firstServiceIndex: 66 }]);
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 65 })).result,
  ).toEqual({ _tag: 'Success', success: commands[64] });
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 66 })).result,
  ).toEqual({ _tag: 'Success', success: commands[65] });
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
