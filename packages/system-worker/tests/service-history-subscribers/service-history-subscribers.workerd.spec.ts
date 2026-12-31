import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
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
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import { getServiceActorChain } from '../../src/ServiceActorChain/getServiceActorChain.ts';
import type { ServiceActorChain } from '../../src/ServiceActorChain/ServiceActorChain.ts';
import { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import { EvaluatedServiceCommandSchema } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { serviceVersionChainNameUtils } from '../../src/ServiceVersionChain/serviceVersionChainName.ts';
import { serviceVersionRepoNameUtils } from '../../src/ServiceVersionRepo/serviceVersionRepoName.ts';
import { requireAuthoredWorkerConfig } from '../../src/workerConfiguration/workerConfiguration.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';
import { testIn } from '../workerdProject.ts';

import { system } from './system.ts';

const it = testIn('service-history-subscribers');
const testV2 = testIn('service-history-subscribers-v2');

const sourceKey = {
  systemId: getInstanceSystemId(),
  serviceName: 'reservations',
  serviceVersion: 1,
};
const actorKey = {
  ...sourceKey,
  actorName: 'operator',
  actorVersion: 1,
  identity: { userId: 'one' },
};
const outcome = {
  _tag: 'Success',
  success: null,
  finalizedAt: new Date('2026-10-22T12:00:00Z'),
} as const;
const command = Schema.decodeUnknownSync(
  Schema.toType(EvaluatedServiceCommandSchema),
)({
  id: 'cmd_actor_binding',
  serviceIndex: 1,
  serviceName: 'reservations',
  serviceVersion: 1,
  commandName: 'createReservation',
  contractVersion: 1,
  payload: JSON.stringify({
    reservationId: 'rsv_actor_binding',
    expiresAt: 60_000,
  }),
  origin: 'session',
  actorName: 'operator',
  actorVersion: 1,
  claims: { identity: { userId: 'one' }, claims: { department: 'billing' } },
  nodeId: 'node_actor_binding',
  sessionName: 'operator',
  sessionId: 'sesn_actor_binding',
  sessionIndex: 1,
  pushIndex: 1,
  outcome,
  dispositionChainHash: advanceDispositionChainHash({
    previousDispositionChainHash: genesisDispositionChainHash(),
    serviceIndex: 1,
    commandId: 'cmd_actor_binding',
    outcome,
  }),
  operations: [
    {
      operationName: 'create',
      operationIndex: 0,
      modelName: 'reservation',
      modelVersion: 1,
      resourceId: 'rsv_actor_binding',
      body: JSON.stringify({ attributes: { expiresAt: 60_000 } }),
    },
  ],
});
const resources = makeDrizzleSchemaFromTable(reservation.table);
const parallelKey = { ...actorKey, serviceVersion: 2, actorVersion: 2 };
const expectedResources = [
  {
    id: 'rsv_actor_binding',
    expiresAt: 60_000,
    createdAt: outcome.finalizedAt,
    updatedAt: outcome.finalizedAt,
  },
];

const historyFor = (version: number) =>
  env.SERVICE_VERSION_CHAIN.getByName(
    Effect.runSync(
      serviceVersionChainNameUtils.makeName({
        ...sourceKey,
        serviceVersion: version,
      }),
    ),
  );
const actorFor = (key: typeof actorKey) =>
  env.SERVICE_ACTOR_VERSION_REPO.getByName(
    Effect.runSync(serviceActorVersionRepoNameUtils.makeName(key)),
  );
const projection = (actor: ReturnType<typeof actorFor>) =>
  runInDurableObject(actor, ({ db, schema, key }) => ({
    key,
    resources: db.select().from(resources).all(),
    head: db.select().from(schema.materializationHead).all(),
    outbox: db.select().from(schema.exposedCommandOutbox).all(),
  }));
const subscribers = (history: ReturnType<typeof historyFor>) =>
  runInDurableObject(history, ({ db, schema }) => {
    const table = schema.actorVersionRepoFanoutSubscribers;
    return db
      .select()
      .from(table)
      .orderBy(table.actorName, table.identityKey)
      .all();
  });

async function startActor(key: typeof actorKey) {
  const actor = actorFor(key);
  await actor.awaitStartup();
  await runDurableObjectAlarm(actor);
  await vi.waitUntil(async () => {
    const { result } = await actor.getInitializationStatus();
    return result._tag === 'Success' && result.success.status === 'ready';
  });
  return actor;
}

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

async function published(sourceKey: typeof actorKey) {
  const chain: Pick<ServiceActorChain, 'readExposedCommands'> = Effect.runSync(
    getServiceActorChain({ key: sourceKey }),
  );
  return (
    await chain.readExposedCommands({
      sourceKey,
      afterIndex: 0,
      throughIndex: 1,
      limit: 1,
    })
  ).result;
}

it('sends the private resolution only to the issuing Actor projection with its original identity', async () => {
  const history = historyFor(1);
  expect(
    (await history.appendEvaluatedCommands({ commands: [command] })).result
      ._tag,
  ).toBe('Success');
  if (command.origin !== 'session') {
    expect.fail('Expected the Actor command');
  }
  const resolution = {
    nodeId: command.nodeId,
    sessionName: command.sessionName,
    pushIndex: command.pushIndex,
    claims: { identity: { userId: 'one' } },
    outcome,
  };
  const members = [
    { key: actorKey, expected: resolution },
    { key: { ...actorKey, identity: { userId: 'two' } }, expected: null },
    { key: { ...actorKey, actorName: 'auditor' }, expected: null },
  ];
  const owner = env.SERVICE_VERSION_REPO.getByName(
    Effect.runSync(serviceVersionRepoNameUtils.makeName(sourceKey)),
  );
  await runInDurableObject(owner, instance => {
    vi.spyOn(instance, 'checkSessionAccess');
  });
  const bob = members[1]!.key;
  expect(actorFor(actorKey).id.equals(actorFor({ ...actorKey }).id)).toBe(true);
  expect(actorFor(actorKey).id.equals(actorFor(bob).id)).toBe(false);
  expect(
    Effect.runSync(getServiceActorChain({ key: actorKey })).id.equals(
      Effect.runSync(getServiceActorChain({ key: bob })).id,
    ),
  ).toBe(false);
  for (const { key } of members) await startActor(key);
  await runInDurableObject(history, instance =>
    requireAuthoredWorkerConfig().managedRuntime.runPromise(
      instance.actorVersionRepoFanout.drain(),
    ),
  );
  expect(await subscribers(history)).toEqual([
    {
      actorName: 'auditor',
      identityKey: '{"userId":"one"}',
      acknowledgedServiceIndex: 1,
    },
    {
      actorName: 'operator',
      identityKey: '{"userId":"one"}',
      acknowledgedServiceIndex: 1,
    },
    {
      actorName: 'operator',
      identityKey: '{"userId":"two"}',
      acknowledgedServiceIndex: 1,
    },
  ]);
  for (const { key, expected } of members) {
    const view = await projection(actorFor(key));
    expect(view.key).toEqual(key);
    expect(view.resources).toEqual(expectedResources);
    expect(view.head).toMatchObject([{ serviceIndex: 1 }]);
    await expect
      .poll(() => published(key))
      .toMatchObject({
        _tag: 'Success',
        success: [
          { id: command.id, serviceIndex: 1, commandResolution: expected },
        ],
      });
    await expect
      .poll(async () => (await projection(actorFor(key))).outbox)
      .toEqual([]);
  }
  await runInDurableObject(owner, instance => {
    expect(instance.checkSessionAccess).not.toHaveBeenCalled();
  });
  expect(actorFor(parallelKey).id.equals(actorFor(actorKey).id)).toBe(false);
});

testV2(
  'materializes a separate release view without the prior Actor private resolution',
  async () => {
    const history = historyFor(2);
    expect(
      (await history.appendEvaluatedCommands({ commands: [command] })).result
        ._tag,
    ).toBe('Success');
    const actor = await startActor(parallelKey);
    await runInDurableObject(history, instance =>
      requireAuthoredWorkerConfig().managedRuntime.runPromise(
        instance.actorVersionRepoFanout.drain(),
      ),
    );
    expect(await projection(actor)).toMatchObject({
      key: parallelKey,
      resources: expectedResources,
      head: [{ serviceIndex: 1 }],
    });
    await expect
      .poll(() => published(parallelKey))
      .toMatchObject({
        _tag: 'Success',
        success: [{ id: command.id, commandResolution: null }],
      });
  },
);

testV2(
  'starts future release projections without prior release state',
  async () => {
    const actor = await startActor(parallelKey);
    expect(await projection(actor)).toMatchObject({
      resources: [],
      head: [{ serviceIndex: 0 }],
      outbox: [],
    });
  },
);

const wrongOwner = [
  { systemId: 'sys_other' },
  { serviceName: 'other' },
  { serviceVersion: 2 },
];
const badIndex = 'fanout-subscriber-index-invalid';
it.each([
  ...wrongOwner.map(change => ({
    change,
    code: 'fanout-subscriber-owner-mismatch',
  })),
  { change: { actorName: 'unknown' }, code: 'actor-version-unsupported' },
  { change: { actorVersion: 2 }, code: 'actor-version-unsupported' },
  { change: { actorVersion: 0 }, code: 'repo-key-encode-failed' },
  { change: { serviceVersion: 0 }, code: 'repo-key-encode-failed' },
  ...[-1, 0.5, 2, Number.MAX_SAFE_INTEGER + 1].map(currentIndex => ({
    change: { currentIndex },
    code: badIndex,
  })),
])(
  'refuses enrollment with $change without adding a subscriber',
  async ({ change, code }) => {
    const history = historyFor(1);
    expect(
      (await history.appendEvaluatedCommands({ commands: [command] })).result
        ._tag,
    ).toBe('Success');
    using fanout = await history.actorVersionRepoFanout;
    const { result } = await fanout.subscribe({
      ...actorKey,
      currentIndex: 1,
      ...change,
    });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(await subscribers(history)).toEqual([]);
  },
);

it.each(wrongOwner)(
  'refuses a mismatched projection source %j',
  async change => {
    const history = historyFor(1);
    expect(
      (await history.appendEvaluatedCommands({ commands: [command] })).result
        ._tag,
    ).toBe('Success');
    const actor = await startActor(actorKey);
    await runInDurableObject(history, instance =>
      requireAuthoredWorkerConfig().managedRuntime.runPromise(
        instance.actorVersionRepoFanout.drain(),
      ),
    );
    // The valid publication can finish independently of the rejected request.
    await expect.poll(async () => (await projection(actor)).outbox).toEqual([]);
    const before = await subscribers(history);
    const view = await projection(actor);
    await runInDurableObject(actor, instance => {
      expect(() =>
        instance.actorVersionRepoFanoutSubscriber({ ...sourceKey, ...change }),
      ).toThrow('Service source does not match the bound service projection');
    });
    expect(await subscribers(history)).toEqual(before);
    expect(await projection(actor)).toEqual(view);
  },
);

const releases = system.services.reservations.releases;
// 1. Interrupt delivery. 2. Remove the definition. 3. Recover by alarm.
it.each([
  {
    absent: 'actor',
    available: { ...releases, 1: { ...releases[1], actors: {} } },
    code: 'actor-version-unsupported',
  },
  {
    absent: 'release',
    available: { 2: releases[2] },
    code: 'service-version-unsupported',
  },
])(
  'retains pending delivery across a missing $absent and resumes from its checkpoint after eviction',
  async ({ available, code }) => {
    const history = historyFor(1);
    const actor = await startActor(actorKey);
    const config = requireAuthoredWorkerConfig();
    // 1. Stop before the Actor commits.
    const unavailable = vi
      .spyOn(
        ServiceActorVersionRepo.prototype,
        'actorVersionRepoFanoutSubscriber',
      )
      .mockImplementation(() => {
        throw new Error('Actor receiving code unavailable before commit');
      });
    expect(
      (await history.appendEvaluatedCommands({ commands: [command] })).result
        ._tag,
    ).toBe('Success');
    await expect(
      runInDurableObject(history, instance =>
        config.managedRuntime.runPromise(
          instance.actorVersionRepoFanout.drain(),
        ),
      ),
    ).rejects.toThrow('Actor receiving code unavailable before commit');
    const page = async () =>
      (await history.getEvaluatedCommandPage({ afterIndex: 0 })).result;
    const retained = {
      _tag: 'Success',
      success: { rows: [command], lastIndex: 1 },
    };
    const pending = [
      {
        actorName: 'operator',
        identityKey: '{"userId":"one"}',
        acknowledgedServiceIndex: 0,
      },
    ];
    expect(await subscribers(history)).toEqual(pending);
    expect(await page()).toEqual(retained);
    const empty = await projection(actor);
    expect(empty).toMatchObject({
      resources: [],
      head: [{ serviceIndex: 0 }],
      outbox: [],
    });

    // 2. Keep the enrolled cursor while its definition is absent.
    const original = config.system;
    Object.defineProperty(config, 'system', {
      value: {
        ...system,
        services: {
          reservations: {
            ...system.services.reservations,
            releases: available,
          },
        },
      },
    });
    try {
      await evictDurableObject(history);
      expect(
        await runInDurableObject(history, instance =>
          config.managedRuntime.runPromise(
            instance.actorVersionRepoFanout.drain().pipe(Effect.flip),
          ),
        ),
      ).toMatchObject({ code });
      using fanout = await history.actorVersionRepoFanout;
      expect(
        (await fanout.subscribe({ ...actorKey, currentIndex: 1 })).result,
      ).toMatchObject({ _tag: 'Failure', failure: { code } });
      expect(await subscribers(history)).toEqual(pending);
      expect(await page()).toEqual(retained);
      expect(await projection(actor)).toEqual(empty);
      expect(
        await runInDurableObject(history, (_, { storage }) =>
          storage.getAlarm(),
        ),
      ).not.toBeNull();
    } finally {
      Object.defineProperty(config, 'system', { value: original });
    }

    // 3. Only an acknowledged retry advances the cursor.
    await evictDurableObject(actor);
    await evictDurableObject(history);
    unavailable.mockRestore();
    await runInDurableObject(history, (_, { storage }) =>
      storage.setAlarm(Date.now() + 60_000),
    );
    await runDurableObjectAlarm(history);
    await expect
      .poll(() => subscribers(history))
      .toEqual([
        {
          actorName: 'operator',
          identityKey: '{"userId":"one"}',
          acknowledgedServiceIndex: 1,
        },
      ]);
    expect(await page()).toEqual(retained);
    expect(await projection(actor)).toMatchObject({
      key: actorKey,
      resources: expectedResources,
      head: [{ serviceIndex: 1 }],
    });
    await expect
      .poll(() => published(actorKey))
      .toMatchObject({ _tag: 'Success', success: [{ id: command.id }] });
  },
);
