import { ServiceAgentRepo } from '@zerospin/agent-worker/AgentRepos';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import { emptyTelemetryBatch, type IRpcEnvelope } from '@zerospin/logger';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  createExecutionContext,
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, assert, beforeEach, describe, expect, vi } from 'vitest';

import { readAgentMaterializedTables } from '../../src/agentRepo/agentMaterializedTables.ts';
import {
  initializeMigratableSchema,
  preflightRepoStorage,
} from '../../src/makeMigratableDORepo/initializeMigratableSchema.ts';
import { getServiceVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { AgentEnrollmentWorker } from '../../src/projection/AgentEnrollmentWorker.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { serviceAgentRepoDbConfig } from '../../src/ServiceAgentRepo/serviceAgentRepoDbConfig.ts';
import { serviceAgentRepoMigratableDORepoConfig as repoConfig } from '../../src/ServiceAgentRepo/serviceAgentRepoMigratableDORepoConfig.ts';
import type { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { serviceChainNameUtils } from '../../src/ServiceChain/serviceChainName.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import { EvaluatedServiceCommandSchema } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { serviceVersionChainNameUtils } from '../../src/ServiceVersionChain/serviceVersionChainName.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import type { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
import {
  agentInputFixture,
  observeAgentRecoveryErrors,
  readAgentInputPages,
  readMaterializationHead,
} from '../agentInputFixture.ts';
import { readPendingAgentOccurrences } from '../readPendingAgentOccurrences.ts';
import { isWorkerdProject, testIn } from '../workerdProject.ts';

import {
  resetServiceExpiryScheduleState,
  serviceExpiryScheduleState as schedule,
} from './serviceExpiryControls.ts';
import { serviceExpiryV1 as agent } from './serviceExpiryV1.ts';
import { serviceExpiryV2 } from './serviceExpiryV2.ts';
import { system } from './system.ts';

const it = testIn('agent-node-service');
const testWithSeparateAgentWorker = testIn('agent-node-service-split');

declare module 'vitest' {
  interface TaskMeta {
    manualCatalogAlarms?: boolean;
  }
}

declare global {
  namespace Cloudflare {
    interface Env {
      AGENT_TEST_SERVICE_HISTORY: Env['SERVICE_VERSION_CHAIN'];
      AGENT_TEST_SERVICE_HISTORY_V2: Env['SERVICE_VERSION_CHAIN'];
      AGENT_TEST_SERVICE_ACTOR_V2: Env['SERVICE_ACTOR_VERSION_REPO'];
    }
  }
}

type IAdmission = Parameters<ServiceChain['admitFromServiceAgentNode']>[0];
type IRegistration = Parameters<SystemRepo['registerRepo']>[0];

const rootControl = 'service-agent-test/';
const admissionFault = rootControl + 'admission-fault';
const address = { serviceName: 'agent-reservations' };
const ownerKey = {
  systemId: getInstanceSystemId(),
  ...address,
  serviceVersion: 1,
};
const agents = system.services['agent-reservations'].agents;
const agentKey = () => ({
  ...ownerKey,
  agentName: agent.agentName,
  agentVersion: agents['service-expiry'].agentVersion,
});
const now = Date.UTC(2030, 0, 1);
const reservation = {
  reservationId: 'arv_1',
  expiresAt: now + 1000,
  action: 'create',
};
const change = {
  ...address,
  serviceVersion: 1,
  origin: 'direct',
  commandName: 'changeServiceReservation',
  contractVersion: 1,
} as const;
const createPayload = JSON.stringify(reservation);
const expiry = {
  ...address,
  serviceVersion: 1,
  agentName: 'service-expiry',
  agentVersion: 1,
  commandName: 'expireServiceReservation',
  contractVersion: 1,
  payload: JSON.stringify({
    resourceId: 'arv_1',
    dueAt: reservation.expiresAt,
  }),
} as const;
const success = { _tag: 'Success' };
const initialized = { _tag: 'Success', success: [] };
const ready = { _tag: 'Success', success: null };
const staleProducer = {
  _tag: 'Failure',
  failure: { code: 'agent-node-producer-version-conflict' },
};
const systemRepo = () => env.SYSTEM_REPO.getByName('system');
const fixture = () => env.AGENT_TEST_SYSTEM_REPO.getByName('system');
const ownerHistory = () =>
  env.AGENT_TEST_SERVICE_HISTORY.getByName(
    Effect.runSync(serviceVersionChainNameUtils.makeName(ownerKey)),
  );

const agentRepo = (agentName: string = agent.agentName) =>
  env.SERVICE_AGENT_REPO.getByName(
    Effect.runSync(
      repoConfig.nameUtils.makeName({
        ...address,
        systemId: ownerKey.systemId,
        agentName,
      }),
    ),
  );
const source = () =>
  env.SERVICE_CHAIN.getByName(
    Effect.runSync(
      serviceChainNameUtils.makeName({
        ...address,
        systemId: ownerKey.systemId,
      }),
    ),
  );
beforeEach(async ({ task }) => {
  await reset();
  // Registration arms recovery immediately in a separate Worker. Keep that
  // Worker from starting an Agent while a test changes its physical layout.
  if (task.meta.manualCatalogAlarms) {
    await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  }
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const spec = makeSystemSpec({ system });
  const accepted = env.AGENT_TEST_SYSTEM_REPO
    ? await fixture().acceptFixtureSystemSpec(spec)
    : await systemRepo().registerSystemSpec({ spec });
  expect(accepted.result).toMatchObject(success);
});
afterEach(async () => {
  vi.restoreAllMocks();
  Reflect.set(agents, 'service-expiry', agent);
  Reflect.deleteProperty(agents, 'additional-expiry');
  resetServiceExpiryScheduleState();
  await reset();
});
class ReservationsWorker extends AgentEnrollmentWorker {
  protected override get hostedRelease() {
    return {
      ...address,
      serviceVersion: 1,
      agentName: 'service-expiry',
      agentVersion: 1,
    };
  }
}
it('routes storage checks, initialization, delivery and table reads to the bound hosted AgentRepo', async () => {
  const worker = new ReservationsWorker(createExecutionContext(), env);
  const key = {
    systemId: ownerKey.systemId,
    ...address,
    agentName: expiry.agentName,
  };
  const name = Effect.runSync(repoConfig.nameUtils.makeName(key));
  expect((await worker.preflightAgentStorage(key)).result).toMatchObject(
    success,
  );
  expect(
    (
      await worker.initializeAgentRepo(key, {
        expectedBinding: { serviceVersion: 1, agentVersion: 1 },
      })
    ).result,
  ).toEqual(ready);
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  const page = await ownerHistory().getEvaluatedCommandPage({ afterIndex: 0 });
  if (page.result._tag === 'Failure') {
    expect.fail(JSON.stringify(page.result.failure));
  }
  expect(
    (
      await worker.deliverServiceAgentProjection(
        ownerKey,
        {
          agentName: 'service-expiry',
          agentVersion: 1,
        },
        page.result.success,
      )
    ).result,
  ).toMatchObject(success);
  expect(
    (
      await worker.getAgentRepoTableRows('SERVICE_AGENT_REPO', name, {
        tableName: 'initializationState',
      })
    ).result,
  ).toMatchObject({ success: { rows: [{ status: 'ready' }] } });
});

const otherOwners = [
  ['System', { systemId: 'sys_other' }],
  ['Service', { serviceName: 'other' }],
  ['Service version', { serviceVersion: 2 }],
] as const;
const otherAgents = [
  ...otherOwners,
  ['Agent', { agentName: 'other' }],
  ['Agent version', { agentVersion: 2 }],
] as const;
it.each(otherAgents)(
  'refuses a different hosted %s before opening its Repo',
  async (_, override) => {
    const worker = new ReservationsWorker(createExecutionContext(), env);
    const key = { ...agentKey(), ...override };
    const lookup = vi.spyOn(env.SERVICE_AGENT_REPO, 'getByName');
    if (
      key.serviceVersion === ownerKey.serviceVersion &&
      key.agentVersion === 1
    ) {
      const name = Effect.runSync(
        repoConfig.nameUtils.makeName({
          systemId: key.systemId,
          serviceName: key.serviceName,
          agentName: key.agentName,
        }),
      );
      await expect(
        worker.getAgentRepoTableRows('SERVICE_AGENT_REPO', name, {
          tableName: 'initializationState',
        }),
      ).rejects.toThrow('Hosted Agent address mismatch');
    }
    const { agentName, agentVersion, ...owner } = key;
    await expect(
      worker.deliverServiceAgentProjection(
        owner,
        { agentName, agentVersion },
        { rows: [], lastIndex: 0 },
      ),
    ).rejects.toThrow('Hosted Agent address mismatch');
    expect(lookup).not.toHaveBeenCalled();
  },
);
function rootInputRecords(kind: 'admission' | 'registration') {
  return env.BUCKET.list({ prefix: rootControl + kind + '/' });
}

async function readRootInputs<Input>(kind: 'admission' | 'registration') {
  const records = await rootInputRecords(kind);
  return Promise.all(
    records.objects.map(async ({ key }) => {
      const record = await env.BUCKET.get(key);
      if (record === null) throw new Error('Missing root Worker input ' + key);
      return record.json<Input>();
    }),
  );
}

async function clearRootInputs(kind: 'admission' | 'registration') {
  const records = await rootInputRecords(kind);
  await env.BUCKET.delete(records.objects.map(({ key }) => key));
}

async function firstAdmission() {
  const [input] = await readRootInputs<IAdmission>('admission');
  if (input === undefined) expect.fail('Expected a Service Agent admission');
  return input;
}

async function ownerTip() {
  const chain = await Effect.runPromise(
    getServiceVersionChain({ key: ownerKey }),
  );
  const { result } = await chain.getEvaluatedCommandPage({
    afterIndex: 0,
    maxIndex: 0,
  });
  return result._tag === 'Success' ? result.success.lastIndex : result.failure;
}

async function acknowledgedIndex() {
  const { result }: IRpcEnvelope<IRepoTableData> =
    await ownerHistory().getRepoTableRows({
      tableName: 'agentVersionRepoFanoutSubscribers',
    });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
  const { agentName, agentVersion } = agentKey();
  const subscriptions = result.success.rows.filter(
    row => row.agentName === agentName && row.agentVersion === agentVersion,
  );
  expect(subscriptions.length).toBeLessThanOrEqual(1);
  return subscriptions[0]?.acknowledgedServiceIndex;
}

// 1. Enroll V1. 2. Select V2 before the reply. 3. Verify no V1 activation.
it('ignores an enrollment reply after selection moves to a newer Agent', async () => {
  // 1 — Wait for ServiceVersionChain to commit the subscription.
  const gate = 'agent-test/enrollment';
  await env.BUCKET.put(gate, 'hold-reply');
  const installing = agentRepo().initialize();
  try {
    await expect
      .poll(() => env.BUCKET.head('agent-test/enrolled'))
      .not.toBeNull();
    expect(await acknowledgedIndex()).toBe(0);
    // 2 — Change selection while only the acknowledgement is outstanding.
    Reflect.set(agents, 'service-expiry', serviceExpiryV2);
    const accepted = await fixture().acceptFixtureSystemSpec(
      makeSystemSpec({ system }),
    );
    expect(accepted.result).toMatchObject(success);
  } finally {
    await env.BUCKET.delete(gate);
  }
  // 3 — The stale reply cannot activate the old producer.
  expect((await installing).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'agent-node-deployment-pending' },
  });
  expect(await tableRows('agentNodeProducers')).toEqual([]);
  expect((await state()).initialization).toMatchObject({
    agentVersion: 1,
    status: 'enrolling',
  });
});

it('refuses a malformed page before starting a cold AgentRepo', async () => {
  await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  await runInDurableObject(agentRepo(), async repo => {
    const tables = () =>
      repo.db.all(
        sql`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`,
      );
    expect(tables()).toEqual([]);

    expect(
      (
        await repo.receiveAgentProjection(ownerKey, 1, {
          rows: [],
          lastIndex: -1,
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'agent-node-page-invalid' },
    });
    expect(tables()).toEqual([]);
  });
});

it('commits an empty import and preserves the active installation across eviction', async () => {
  expect((await agentRepo().initialize()).result).toEqual(ready);
  const installed = await state();
  expect(installed).toMatchObject({
    initialization: { status: 'ready', agentVersion: 1 },
    head: {
      serviceIndex: 0,
      serviceVersion: 1,
      dispositionChainHash: genesisDispositionChainHash(),
    },
    occurrences: [],
    producer: 0,
  });
  expect(await acknowledgedIndex()).toBe(0);
  await evictDurableObject(agentRepo());
  await env.BUCKET.put('agent-test/import', 'forbid');
  await env.BUCKET.put('agent-test/enrollment', 'before');
  await env.BUCKET.put('agent-test/forbid-activation', '');
  expect((await agentRepo().initialize()).result).toEqual(ready);
  expect(await state()).toEqual(installed);
  expect(await env.BUCKET.head('agent-test/offered')).toBeNull();
});

it.each([
  ['repeated row', 'duplicate'],
  ['mismatched resource ID', 'identity'],
  ['checkpoint behind the cursor', 'checkpoint'],
  ['non-boolean deletion flag', 'deleted'],
])(
  'rejects an owner page with a %s without moving the import cursor',
  async (_, fault) => {
    // Owner registration can start the import before the fault is armed.
    const background = vi
      .spyOn(ServiceAgentRepo.prototype, 'initialize')
      .mockRejectedValue(new Error('hold background installation'));
    for (const reservationId of ['arv_1', 'arv_2']) {
      const payload = JSON.stringify({ ...reservation, reservationId });
      await source().executeDirectCommand({
        command: { ...change, payload },
      });
    }
    await expect.poll(ownerTip).toBe(2);
    await env.BUCKET.put('agent-test/import', 'invalid-' + fault);
    background.mockRestore();
    expect((await agentRepo().initialize()).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'branch-resource-invalid' },
    });
    await evictDurableObject(agentRepo());
    const prefix = await runInDurableObject(agentRepo(), ({ db, schema }) => ({
      cursor: db.select().from(schema.importCursor).get(),
      staged: db.select().from(schema.importResources).all(),
    }));
    expect(prefix).toMatchObject({
      cursor: {
        lastIndex: 1,
        modelName: 'agentReservation',
        resourceId: 'arv_1',
      },
      staged: [{ modelName: 'agentReservation', resourceId: 'arv_1' }],
    });
    expect(await state()).toMatchObject({
      head: undefined,
      occurrences: [],
      modelRows: [],
      initialization: { status: 'initializing' },
    });
    expect(await acknowledgedIndex()).toBeUndefined();
    expect(await tableRows('agentNodeProducers')).toEqual([]);
  },
);

it('resumes a paged import through 121 and first receives 122 after enrollment', async () => {
  // Both retained releases must participate before the root Chain's 64-command window fills.
  const secondOwner = await Effect.runPromise(
    getServiceVersionRepo({ key: { ...ownerKey, serviceVersion: 2 } }),
  );
  expect((await secondOwner.awaitStartup()).result).toMatchObject(success);

  const initialize = ServiceAgentRepo.prototype.initialize;
  const background = vi
    .spyOn(ServiceAgentRepo.prototype, 'initialize')
    .mockRejectedValue(new Error('hold background installation'));
  for (let i = 1; i <= 121; i++) {
    const payload = JSON.stringify({
      ...reservation,
      reservationId: 'arv_' + i,
    });
    const result = await source().executeDirectCommand({
      command: { ...change, payload },
    });
    expect(result.result).toMatchObject({ success });
    if (i === 64) {
      const owner = await Effect.runPromise(
        getServiceVersionRepo({ key: ownerKey }),
      );
      // The terminal branch read publishes evaluated commands before returning.
      expect((await owner.readPage(null, 64)).result).toMatchObject({
        success: { checkpoint: { caughtUpThrough: 64 } },
      });
      expect(await ownerTip()).toBe(64);
      await expect
        .poll(async () => {
          await source().onAlarm();
          return tableRows('finalizedPosition');
        })
        .toMatchObject([{ compactedThroughIndex: 64 }]);
    }
  }

  // Publish the second page while background Agent installation is still held.
  await source().onAlarm();
  await expect.poll(ownerTip).toBe(121);
  const history = ownerHistory();
  const { result } = await history.getEvaluatedCommandPage({
    afterIndex: 120,
  });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
  const dispositionChainHash = result.success.rows[0]!.dispositionChainHash;

  // An interrupted page leaves no partial schedule. The next read must use the durable cursor.
  await env.BUCKET.put('agent-test/import', 'interrupt');
  await expect(
    runInDurableObject(agentRepo(), instance => initialize.call(instance)),
  ).rejects.toThrow('Agent import interrupted');
  expect(
    await (await env.BUCKET.get('agent-test/interrupted'))?.json(),
  ).toMatchObject({ lastIndex: 64 });
  expect(await state()).toMatchObject({ head: undefined, occurrences: [] });
  expect(await acknowledgedIndex()).toBeUndefined();
  await evictDurableObject(agentRepo());
  await env.BUCKET.put('agent-test/import', 'resume');
  await env.BUCKET.put('agent-test/enrollment', 'after');
  await expect(Promise.resolve(agentRepo().onAlarm())).rejects.toThrow(
    'Lost enrollment reply',
  );
  const installed = await state();
  expect(installed).toMatchObject({
    initialization: { status: 'enrolling' },
    head: { serviceIndex: 121, dispositionChainHash },
    producer: 0,
  });
  expect(installed.occurrences).toHaveLength(121);
  expect(await (await env.BUCKET.get('agent-test/offered'))?.json()).toEqual({
    agentName: expiry.agentName,
    agentVersion: 1,
    checkpoint: { caughtUpThrough: 121, dispositionChainHash },
  });
  expect(await acknowledgedIndex()).toBe(121);

  // Publish while enrollment is incomplete. Recovery must reuse the committed checkpoint.
  const payload = JSON.stringify({
    ...reservation,
    action: 'update',
    expiresAt: now + 2000,
  });
  await source().executeDirectCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(122);
  await evictDurableObject(agentRepo());
  await env.BUCKET.put('agent-test/import', 'forbid');
  await env.BUCKET.delete('agent-test/enrollment');
  const delivery = vi.spyOn(
    ServiceAgentRepo.prototype,
    'receiveAgentProjection',
  );
  background.mockRestore();
  expect((await agentRepo().initialize()).result).toEqual(ready);
  await history.onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(122);
  expect(delivery.mock.calls[0]![2].rows).toMatchObject([
    { serviceIndex: 122 },
  ]);
  const active = await state();
  expect(active.initialization?.status).toBe('ready');
  expect(active.head?.serviceIndex).toBe(122);
  expect(active.occurrences).toContainEqual({
    commandName: expiry.commandName,
    resourceId: 'arv_1',
    dueAt: now + 2000,
  });
}, 30000);

async function state() {
  return runInDurableObject(agentRepo(), ({ db, schema }) => ({
    occurrences: readPendingAgentOccurrences(db),
    pending: db.select().from(schema.commandDeliveryOutbox).all(),
    head: db.select().from(schema.materializationHead).get(),
    initialization: db.select().from(schema.initializationState).get(),
    modelRows:
      db.all(
        sql`SELECT name FROM sqlite_master WHERE name = '__agent_view_agentReservation'`,
      ).length === 0
        ? []
        : db.all<{ id: string; expiresAt: number }>(
            sql`SELECT * FROM __agent_view_agentReservation ORDER BY id`,
          ),
    producer:
      db.select().from(schema.producerPosition).get()?.lastPushIndex ?? 0,
  }));
}

it('admits a hosted wake once from a warm pinned AgentRepo without registering again', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  await agentRepo().onAlarm();
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const registerRepo = vi
    .fn()
    .mockRejectedValue(new Error('unexpected hosted registration'));
  const services = env as unknown as Record<string, unknown>;
  const previous = services.ZEROSPIN_HOSTED_REGISTRATION;
  const metadata = services.ZEROSPIN_VERSION_METADATA;
  try {
    services.ZEROSPIN_VERSION_METADATA = { id: 'v1' };
    services.ZEROSPIN_HOSTED_REGISTRATION = { registerRepo };
    await agentRepo().onAlarm();
    await expect
      .poll(async () => (await rootInputRecords('admission')).objects)
      .toHaveLength(1);
    await expect.poll(async () => (await state()).pending).toEqual([]);
    await agentRepo().onAlarm();
    expect(registerRepo).not.toHaveBeenCalled();
  } finally {
    if (previous === undefined) delete services.ZEROSPIN_HOSTED_REGISTRATION;
    else services.ZEROSPIN_HOSTED_REGISTRATION = previous;
    if (metadata === undefined) delete services.ZEROSPIN_VERSION_METADATA;
    else services.ZEROSPIN_VERSION_METADATA = metadata;
  }
  expect((await state()).occurrences).toEqual([]);
  expect((await rootInputRecords('admission')).objects).toHaveLength(1);
});

it('holds a cold hosted wake until the Agent Worker pin is accepted', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  const repo = agentRepo();
  await evictDurableObject(repo);
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const services = env as unknown as Record<string, unknown>;
  const previous = services.ZEROSPIN_HOSTED_REGISTRATION;
  const metadata = services.ZEROSPIN_VERSION_METADATA;
  const systemId = ownerKey.systemId;
  const priorSystemId = services.ZEROSPIN_SYSTEM_ID;
  try {
    services.ZEROSPIN_SYSTEM_ID = systemId;
    const registerRepo = vi.fn(
      async (_registration: unknown, versionId: string) =>
        versionId === 'accepted'
          ? {
              result: { _tag: 'Success', success: undefined },
              telemetry: emptyTelemetryBatch(),
            }
          : Effect.runPromise(
              makeWorkerRpcEnvelope(
                Effect.fail(makeZerospinError('agent-node-deployment-pending')),
              ),
            ),
    );
    services.ZEROSPIN_VERSION_METADATA = { id: 'unrecognized' };
    services.ZEROSPIN_HOSTED_REGISTRATION = {
      getInstanceSystemId: async () => systemId,
      registerRepo,
    };
    await runInDurableObject(repo, async (cold, ctx) => {
      // Observe the gate rejection before workerd resets the test isolate.
      const gate = vi
        .spyOn(ctx, 'blockConcurrencyWhile')
        .mockImplementation(callback => callback());
      try {
        await expect(cold.onAlarm()).rejects.toThrow(
          'agent-node-deployment-pending',
        );
        expect(await ctx.storage.getAlarm()).toBe(now + 2000);
      } finally {
        gate.mockRestore();
      }
    });
    await evictDurableObject(repo);
    expect((await rootInputRecords('admission')).objects).toHaveLength(0);
    services.ZEROSPIN_VERSION_METADATA = { id: 'accepted' };
    await agentRepo().onAlarm();
    await expect
      .poll(async () => (await rootInputRecords('admission')).objects)
      .toHaveLength(1);
    await expect.poll(async () => (await state()).pending).toEqual([]);
    expect((await state()).occurrences).toEqual([]);
    expect(registerRepo.mock.calls.map(([, versionId]) => versionId)).toEqual([
      'unrecognized',
      'accepted',
    ]);
  } finally {
    if (priorSystemId === undefined) delete services.ZEROSPIN_SYSTEM_ID;
    else services.ZEROSPIN_SYSTEM_ID = priorSystemId;
    if (previous === undefined) delete services.ZEROSPIN_HOSTED_REGISTRATION;
    else services.ZEROSPIN_HOSTED_REGISTRATION = previous;
    if (metadata === undefined) delete services.ZEROSPIN_VERSION_METADATA;
    else services.ZEROSPIN_VERSION_METADATA = metadata;
  }
});

it('keeps projected rows when a null deadline cancels a scheduled command', async () => {
  for (const [index, expiresAt] of [0, now + 1000, 0].entries()) {
    const payload = JSON.stringify({
      ...reservation,
      expiresAt,
      action: index === 0 ? 'create' : 'update',
    });
    await source().executeDirectCommand({
      command: { ...change, payload },
    });
    await expect.poll(ownerTip).toBe(index + 1);
    if (index === 0) {
      expect((await agentRepo().initialize()).result).toEqual(ready);
    } else {
      await ownerHistory().onAlarm();
      await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(index + 1);
    }
    await agentRepo().onAlarm();
    const installed = await state();
    expect(installed.modelRows).toEqual([{ id: 'arv_1', expiresAt }]);
    expect(installed.occurrences).toEqual(
      expiresAt === 0
        ? []
        : [
            {
              commandName: expiry.commandName,
              resourceId: 'arv_1',
              dueAt: expiresAt,
            },
          ],
    );
    expect(installed.producer).toBe(0);
  }
  expect(await acknowledgedIndex()).toBe(3);
});

const commandId =
  /^cmd_agent-reservations_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
async function commandAt(serviceIndex: number) {
  const { result } = await source().getServiceCommand({ serviceIndex });
  if (result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.failure));
  }
  return result.success;
}
it('orders recorded, Node, Agent, direct and external admissions across both Service releases', async () => {
  const chain = source();
  const recorded = {
    source: { ...address, systemId: ownerKey.systemId },
    position: { sourceIndex: 1, operationIndex: 0 },
    command: {
      ...address,
      serviceVersion: 1,
      commandName: change.commandName,
      contractVersion: 1,
      payload: createPayload,
    },
  };
  const first = (await chain.admitFromServiceChain(recorded)).result;
  if (first._tag === 'Failure') throw new Error(first.failure.message);
  if ('_tag' in first.success) expect.fail(first.success.diagnostic);
  expect(first.success.destinationIndex).toBe(1);
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);

  const binding = {
    serviceVersion: 2,
    sessionName: 'operator',
    nodeId: 'node_ordering',
    actorName: 'operator',
    actorVersion: 1,
    claims: { identity: { userId: 'one' }, claims: { department: 'billing' } },
  };
  expect(
    (await chain.registerNode({ ...binding, create: true })).result,
  ).toEqual({ _tag: 'Success', success: true });
  const original = {
    ...address,
    ...binding,
    commandName: 'createReservation',
    contractVersion: 1,
    payload: JSON.stringify({ reservationId: 'rsv_tab', expiresAt: 60_000 }),
    sessionId: 'sesn_ordering' as const,
    sessionIndex: 7,
    pushIndex: 1,
  };
  const fromNode = (await chain.admitFromServiceNode({ commands: [original] }))
    .result;
  if (fromNode._tag === 'Failure') throw new Error(fromNode.failure.message);

  vi.mocked(Date.now).mockReturnValue(now + 1_000);
  await agentRepo().onAlarm();
  await expect
    .poll(() => commandAt(3))
    .toMatchObject({
      origin: 'scheduled',
      agentName: expiry.agentName,
      agentVersion: 1,
      pushIndex: 1,
    });
  const direct = await chain.executeDirectCommand({
    command: {
      ...change,
      serviceVersion: 2,
      commandName: 'performReservationWork',
      payload: JSON.stringify({
        reservationId: 'rsv_provider',
        expiresAt: 60_000,
        mode: 'success',
      }),
    },
  });
  expect(direct.result).toMatchObject({ success });
  expect((await chain.admitFromServiceChain(recorded)).result).toEqual(first);
  expect(
    (await chain.admitFromServiceNode({ commands: [original] })).result,
  ).toEqual(fromNode);

  const rows = await Promise.all([1, 2, 3, 4, 5].map(commandAt));

  expect(
    rows.map(row => {
      assert(row && row.origin !== 'subscription');
      return [row.serviceVersion, row.origin, row.commandName];
    }),
  ).toEqual([
    [1, 'operation', 'changeServiceReservation'],
    [2, 'session', 'createReservation'],
    [1, 'scheduled', 'expireServiceReservation'],
    [2, 'direct', 'performReservationWork'],
    [2, 'continuation', 'recordReservationObservation'],
  ]);
  const ids = rows.map(row => row?.id);
  for (const id of ids) expect(id).toMatch(commandId);
  expect(ids).toEqual([...new Set(ids)].sort());
  expect(first.success.id).toBe(ids[0]);
  expect(rows[0]).toMatchObject(recorded.position);
  expect(rows[1]).toMatchObject(original);
  expect(rows[3]).not.toHaveProperty('actorName');
  expect(rows[4]).not.toHaveProperty('declaration');
  expect(fromNode.success).toEqual([{ _tag: 'Admitted', id: ids[1] }]);
  expect(rows[4]).toMatchObject({
    sourceIndex: 4,
    operationIndex: 1,
  });
  expect(await commandAt(6)).toBeNull();
}, 20_000);

it('restores the 10:00 wake after a 9:59 recovery alarm and admits the Service Agent command', async () => {
  const release = system.services['agent-reservations'].releases[1];
  expect(release.contracts).not.toHaveProperty(expiry.commandName);
  expect(release.scheduled.expireServiceReservation).toBe(
    agent.commandSchedules.expireServiceReservation.contract,
  );
  const ten = Date.UTC(2030, 0, 1, 10);
  const nineFiftyNine = ten - 60_000;
  vi.mocked(Date.now).mockReturnValue(nineFiftyNine);
  for (const [index, expiresAt] of [ten + 60_000, ten].entries()) {
    const action = index === 0 ? 'create' : 'update';
    const payload = JSON.stringify({ ...reservation, expiresAt, action });
    await source().executeDirectCommand({
      command: { ...change, payload },
    });
    await expect.poll(ownerTip).toBe(index + 1);
    if (index === 0) {
      expect((await agentRepo().initialize()).result).toEqual(ready);
    } else {
      await ownerHistory().onAlarm();
      await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(index + 1);
    }
    await agentRepo().onAlarm();
    expect((await state()).occurrences).toMatchObject([
      {
        commandName: expiry.commandName,
        resourceId: 'arv_1',
        dueAt: expiresAt,
      },
    ]);
  }
  await runInDurableObject(agentRepo(), async (repo, { storage }) => {
    await Effect.runPromise(repo.repoAlarms.commitWithRecovery(Effect.void));
    expect(await storage.getAlarm()).toBe(nineFiftyNine);
    await repo.onAlarm();
    expect(await storage.getAlarm()).toBe(ten);
  });
  vi.mocked(Date.now).mockReturnValue(ten);
  await runInDurableObject(agentRepo(), repo => repo.alarm());
  expect((await state()).occurrences).toEqual([]);
  expect((await state()).producer).toBe(1);
  await expect.poll(async () => (await state()).pending).toEqual([]);
  const admitted = await firstAdmission();
  expect(await commandAt(3)).toMatchObject({
    id: expect.stringMatching(commandId),
    pushIndex: admitted.pushIndex,
  });
  expect(admitted.command).not.toHaveProperty('id');
  expect(admitted.command).toEqual({
    ...expiry,
    payload: JSON.stringify({ resourceId: 'arv_1', dueAt: ten }),
  });
  await expect.poll(ownerTip).toBe(3);
  const { result } = await ownerHistory().getEvaluatedCommand({
    serviceIndex: 3,
  });
  expect(result).toMatchObject({
    _tag: 'Success',
    success: {
      ...admitted.command,
      serviceIndex: 3,
      pushIndex: 1,
      outcome: { _tag: 'Success' },
    },
  });
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(3);
  await agentRepo().onAlarm();
  expect((await state()).producer).toBe(1);
  expect(await commandAt(4)).toBeNull();
}, 20000);
async function tableRows(tableName: string) {
  const { result }: IRpcEnvelope<IRepoTableData> =
    await source().getRepoTableRows({ tableName });
  if (result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.failure));
  }
  return result.success.rows;
}
const invalidGrant = 'command-admission-grant-invalid';
const ungranted = {
  commandName: change.commandName,
  payload: createPayload,
};
const mismatch = 'service-command-producer-mismatch';
it.each([
  ['source System', { systemId: 'sys_other' }, {}, mismatch],
  ['source Service', { serviceName: 'other' }, {}, mismatch],
  ['command Service', {}, { serviceName: 'other' }, mismatch],
  ['Agent name', {}, { agentName: 'other' }, mismatch],
  ['Agent version', {}, { agentVersion: 2 }, staleProducer.failure.code],
  ['Service version', {}, { serviceVersion: 2 }, invalidGrant],
  ['contract version', {}, { contractVersion: 2 }, invalidGrant],
  ['ungranted command', {}, ungranted, invalidGrant],
  [
    'payload',
    {},
    { payload: '{"resourceId":"arv_1","dueAt":"invalid"}' },
    'decode-command-payload-failed',
  ],
] as const)(
  'refuses a Service Agent push with invalid %s without appending or advancing',
  async (_, from, command, code) => {
    const chain = source();
    const producer = { agentName: expiry.agentName, agentVersion: 1 };
    expect((await chain.activateAgentVersion(producer)).result).toMatchObject(
      success,
    );
    const before = await tableRows('admissionPosition');
    const rejected = await chain.admitFromServiceAgentNode({
      source: {
        systemId: ownerKey.systemId,
        ...address,
        agentName: expiry.agentName,
        ...from,
      },
      pushIndex: 1,
      command: { ...expiry, ...command },
    });
    expect(rejected.result).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
    expect(await tableRows('admissionPosition')).toEqual(before);
    expect(await tableRows('commands')).toEqual([]);
    expect(await tableRows('agentNodeProducers')).toEqual([
      { ...producer, lastPushIndex: 0 },
    ]);
  },
);
testWithSeparateAgentWorker(
  'completes Agent deadline delivery through ServiceChain and the addressed owner release',
  async () => {
    // The split Worker has its own clock and cannot see the runner's mock.
    vi.restoreAllMocks();
    const dueAt = Date.now() - 1;
    await source().executeDirectCommand({
      command: {
        ...change,
        payload: JSON.stringify({ ...reservation, expiresAt: dueAt }),
      },
    });
    await expect.poll(ownerTip).toBe(1);
    expect((await systemRepo().initialize()).result).toMatchObject({
      _tag: 'Success',
      success: [],
    });
    await expect
      .poll(() => commandAt(2), { timeout: 10_000 })
      .toMatchObject({
        ...expiry,
        payload: JSON.stringify({ resourceId: 'arv_1', dueAt }),
      });
    expect(
      (await source().executeCommand({ serviceIndex: 2 })).result._tag,
    ).toBe('Success');
    expect(await commandAt(3)).toBeNull();
  },
  20000,
);

// 1. Halt a frozen delivery. 2. Check isolation. 3. Recover removal. 4. Install V2.
it.each(['replacement', 'removal and reinstallation'] as const)(
  'preserves halted Service work until %s',
  async transition => {
    // 1 — Leave two frozen commands and one future deadline.
    await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
    for (const reservationId of ['arv_1', 'arv_2', 'arv_3']) {
      const expiresAt =
        reservationId === 'arv_3' ? now + 3000 : reservation.expiresAt;
      await source().executeDirectCommand({
        command: {
          ...change,
          payload: JSON.stringify({ ...reservation, reservationId, expiresAt }),
        },
      });
    }
    await expect.poll(ownerTip).toBe(3);
    const repo = agentRepo();
    expect((await repo.initialize()).result).toEqual(ready);
    await env.BUCKET.put(admissionFault, 'before');
    vi.mocked(Date.now).mockReturnValue(reservation.expiresAt);
    const recoveryErrors = observeAgentRecoveryErrors();
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    await expect.poll(recoveryErrors).toContain('admission unavailable');
    // Submit a frozen command whose contract version is outside the installed grant.
    await runInDurableObject(repo, ({ db }) =>
      db.run(
        sql`UPDATE commandDeliveryOutbox SET contractVersion = 99 WHERE pushIndex = 1`,
      ),
    );
    const frozen = await state();
    expect(frozen.pending).toMatchObject([{ pushIndex: 1 }, { pushIndex: 2 }]);
    expect(frozen.occurrences).toMatchObject([{ resourceId: 'arv_3' }]);
    await clearRootInputs('admission');
    await env.BUCKET.delete(admissionFault);
    const log = vi.spyOn(console, 'error');
    vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    await expect
      .poll(async () => (await state()).initialization?.admissionFailure)
      .not.toBeNull();
    const diagnostic = {
      ...agentKey(),
      commandName: expiry.commandName,
      resourceId: 'arv_1',
      pushIndex: 1,
      code: invalidGrant,
      message: expect.any(String),
    };
    expect(log).toHaveBeenCalledWith(
      '[zerospin] Agent admission stopped',
      diagnostic,
    );
    const halted = await state();
    expect(JSON.parse(halted.initialization!.admissionFailure!)).toEqual(
      diagnostic,
    );
    expect(halted.initialization).toMatchObject({
      retirementPending: true,
      inputFailure: null,
    });
    expect(await commandAt(4)).toBeNull();
    await evictDurableObject(repo);
    vi.mocked(Date.now).mockReturnValue(now + 4000);
    expect(
      (
        await repo.initialize({
          expectedBinding: { serviceVersion: 1, agentVersion: 1 },
          importAttempt: 1,
        })
      ).result,
    ).toEqual(ready);
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    await expect.poll(acknowledgedIndex).toBeUndefined();
    await expect.poll(state).toEqual({
      ...halted,
      initialization: { ...halted.initialization, retirementPending: false },
    });
    {
      expect(
        (
          await repo.receiveAgentProjection(ownerKey, 1, {
            rows: [],
            lastIndex: 3,
          })
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'agent-input-stopped' },
      });
    }
    await repo.onAlarm();
    expect(await readRootInputs<IAdmission>('admission')).toMatchObject([
      { pushIndex: 1 },
    ]);
    expect(await state()).toMatchObject({
      producer: 2,
      pending: frozen.pending,
      occurrences: frozen.occurrences,
      modelRows: frozen.modelRows,
    });
    // 2 — A sibling can activate without changing the halted outbox.
    const sibling = 'additional-expiry';
    Reflect.set(agents, sibling, { ...agent, agentName: sibling });
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
    expect((await systemRepo().initialize()).result).toMatchObject(initialized);
    await agentRepo(sibling).onAlarm();
    await expect.poll(ownerTip).toBe(6);
    expect(await commandAt(4)).toMatchObject({
      agentName: sibling,
      pushIndex: 1,
    });
    expect((await state()).pending).toEqual(frozen.pending);

    // 3 — Interrupt cleanup before commit. Only SystemRepo drives recovery.
    if (transition === 'removal and reinstallation') {
      Reflect.deleteProperty(agents, expiry.agentName);
      expect(
        (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
          .result,
      ).toMatchObject(success);
      vi.spyOn(ServiceAgentRepo.prototype, 'initialize').mockRejectedValueOnce(
        new Error('cleanup unavailable'),
      );
      await expect(Promise.resolve(systemRepo().initialize())).rejects.toThrow(
        'cleanup unavailable',
      );
      expect((await state()).pending).toEqual(frozen.pending);
      await evictDurableObject(fixture());
      await fixture().onAlarm();
      await expect.poll(state).toMatchObject({
        initialization: {
          status: 'stopped',
          admissionFailure: null,
          inputFailure: null,
          materializedTables: '[]',
        },
        producer: 0,
        head: undefined,
        modelRows: [],
        pending: [],
        occurrences: [],
      });
    }

    // 4 — The successor starts its own producer sequence.
    Reflect.set(agents, expiry.agentName, serviceExpiryV2);
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
    await evictDurableObject(repo);
    expect((await systemRepo().initialize()).result).toMatchObject(initialized);
    await repo.onAlarm();
    await expect.poll(async () => (await state()).pending).toEqual([]);
    expect(await commandAt(7)).toMatchObject({ agentVersion: 2, pushIndex: 1 });
    // Finish V2 delivery before restoring the V1 declaration for the next case.
    await expect.poll(ownerTip).toBe(7);
    await ownerHistory().onAlarm();
    await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(7);
    await evictDurableObject(repo);
    expect(await state()).toMatchObject({
      initialization: { agentVersion: 2, admissionFailure: null },
      head: { serviceIndex: 7 },
      producer: 1,
      pending: [],
    });
  },
  20000,
);

it('rearms an identical deadline behind a frozen delivery in producer order', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  const repo = agentRepo();
  expect((await repo.initialize()).result).toEqual(ready);
  vi.mocked(Date.now).mockReturnValue(now + 5000);
  await env.BUCKET.put(admissionFault, 'before');
  const recoveryErrors = observeAgentRecoveryErrors();
  expect(await runDurableObjectAlarm(repo)).toBe(true);
  await expect.poll(recoveryErrors).toContain('admission unavailable');
  const frozen = (await state()).pending;
  expect(frozen).toMatchObject([{ pushIndex: 1, payload: expiry.payload }]);
  for (const [offset, expiresAt] of [0, reservation.expiresAt].entries()) {
    const payload = JSON.stringify({
      ...reservation,
      action: 'update',
      expiresAt,
    });
    await source().executeDirectCommand({
      command: { ...change, payload },
    });
    await expect.poll(ownerTip).toBe(offset + 2);
    await ownerHistory().onAlarm();
    await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(offset + 2);
    expect((await state()).pending).toEqual(frozen);
  }
  await env.BUCKET.delete(admissionFault);
  await env.BUCKET.put('agent-test/unavailable', '');
  vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
  const retryErrors = observeAgentRecoveryErrors();
  expect(await runDurableObjectAlarm(repo)).toBe(true);
  await expect
    .poll(retryErrors)
    .toContain('command-admission-release-unavailable');
  expect((await state()).initialization?.admissionFailure).toBeNull();
  expect(await commandAt(4)).toBeNull();
  expect((await state()).pending).toEqual([
    frozen[0],
    { ...frozen[0], pushIndex: 2 },
  ]);
  const first = await firstAdmission();
  expect(await readRootInputs<IAdmission>('admission')).toEqual([first, first]);
  await env.BUCKET.delete('agent-test/unavailable');
  // Model both replies being lost. The duplicate at 1 acknowledges the full prefix.
  for (const pushIndex of [1, 2]) {
    expect(
      (await source().admitFromServiceAgentNode({ ...first, pushIndex }))
        .result,
    ).toEqual({
      _tag: 'Success',
      success: { agentVersion: 1, acknowledgedPushIndex: pushIndex },
    });
  }
  await clearRootInputs('admission');
  vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
  await repo.onAlarm();
  await expect.poll(async () => (await state()).pending).toEqual([]);
  expect(await readRootInputs<IAdmission>('admission')).toEqual([first]);
  expect(await commandAt(6)).toBeNull();
  expect(await state()).toMatchObject({
    pending: [],
    producer: 2,
    occurrences: [],
  });
}, 20000);

it('keeps frozen delivery for invalid acknowledgements and acknowledges compacted positions without appending', async () => {
  const secondOwner = await Effect.runPromise(
    getServiceVersionRepo({ key: { ...ownerKey, serviceVersion: 2 } }),
  );
  expect((await secondOwner.awaitStartup()).result._tag).toBe('Success');
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  const gate = 'agent-test/pause-execution';
  await env.BUCKET.put(gate, '');
  vi.mocked(Date.now).mockReturnValue(now + 1000);

  const expected = { agentVersion: 1, acknowledgedPushIndex: 1 };
  const view = agentInputFixture(agentRepo(), 'serviceIndex');
  const projected = await view.read();
  for (const mode of [
    'wrong-version',
    'short-checkpoint',
    'malformed',
    'fractional',
    'unexpected-field',
  ]) {
    await env.BUCKET.put(admissionFault, mode);
    const recoveryErrors = observeAgentRecoveryErrors();
    await agentRepo().onAlarm();
    await expect
      .poll(recoveryErrors)
      .toContain('command-delivery-checkpoint-invalid');
    vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
    const frozen = await state();
    expect(frozen.pending).toEqual([
      {
        pushIndex: 1,
        agentVersion: 1,
        serviceVersion: 1,
        commandName: expiry.commandName,
        contractVersion: 1,
        payload: expiry.payload,
      },
    ]);
    expect(frozen.producer).toBe(1);
    expect(frozen.initialization?.admissionFailure).toBeNull();
    expect((await view.read()).rows).toEqual(projected.rows);
    expect(
      await (await env.BUCKET.get('service-agent-test/valid-reply'))?.json(),
    ).toEqual(expected);
  }
  const submitted = await firstAdmission();
  expect(submitted.command).not.toHaveProperty('id');
  await env.BUCKET.delete(admissionFault);
  // The producer can discard its delivery before owner execution.
  await agentRepo().onAlarm();
  await expect
    .poll(() => state())
    .toMatchObject({
      head: { serviceIndex: 1 },
      pending: [],
      occurrences: [],
      producer: 1,
    });
  expect((await view.read()).rows).toEqual(projected.rows);
  expect(await tableRows('admissionPosition')).toMatchObject([
    { lastIndex: 2 },
  ]);
  expect(await tableRows('finalizedPosition')).toMatchObject([
    { lastIndex: 1 },
  ]);
  await env.BUCKET.delete(gate);
  await expect
    .poll(
      async () => {
        await source().onAlarm();
        return ownerTip();
      },
      { timeout: 4000 },
    )
    .toBe(2);
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(2);
  expect(await state()).toMatchObject({
    head: { serviceIndex: 2 },
    pending: [],
    occurrences: [],
    producer: 1,
  });
  const key = agentKey();
  const page = await ownerHistory().getEvaluatedCommandPage({ afterIndex: 1 });
  if (page.result._tag === 'Failure') {
    expect.fail(JSON.stringify(page.result.failure));
  }
  expect(page.result.success.rows).toMatchObject([
    { pushIndex: 1, serviceIndex: 2 },
  ]);
  expect((await state()).head?.dispositionChainHash).toBe(
    page.result.success.rows[0]?.dispositionChainHash,
  );
  {
    expect(
      (
        await agentRepo().receiveAgentProjection(
          ownerKey,
          key.agentVersion,
          page.result.success,
        )
      ).result,
    ).toMatchObject(success);
  }
  await expect
    .poll(async () => {
      await source().onAlarm();
      return tableRows('finalizedPosition');
    })
    .toMatchObject([{ compactedThroughIndex: 2 }]);
  const progress = await tableRows('admissionPosition');
  expect((await source().admitFromServiceAgentNode(submitted)).result).toEqual({
    _tag: 'Success',
    success: expected,
  });
  const producers = await tableRows('agentNodeProducers');
  const changed = await source().admitFromServiceAgentNode({
    ...submitted,
    command: { ...submitted.command, payload: submitted.command.payload + ' ' },
  });
  expect(changed.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'node-admission-conflict' },
  });
  expect(await tableRows('agentNodeProducers')).toEqual(producers);
  expect(
    (await source().admitFromServiceAgentNode({ ...submitted, pushIndex: 3 }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-agent-producer-index-mismatch' },
  });
  expect(await tableRows('admissionPosition')).toEqual(progress);
  expect(await commandAt(3)).toBeNull();
  const next = { agentName: key.agentName, agentVersion: 2 };
  expect((await source().activateAgentVersion(next)).result).toMatchObject(
    success,
  );
  for (const pushIndex of [1, 2]) {
    expect(
      (await source().admitFromServiceAgentNode({ ...submitted, pushIndex }))
        .result,
    ).toMatchObject(staleProducer);
  }

  // Both producers use position 1. Replay V1's actual reply after V2 has replaced it.
  Reflect.set(agents, expiry.agentName, serviceExpiryV2);
  expect(
    (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
      .result,
  ).toMatchObject(success);
  await evictDurableObject(agentRepo());
  expect((await systemRepo().initialize()).result).toMatchObject(initialized);
  await env.BUCKET.put(admissionFault, 'previous');
  const retryErrors = observeAgentRecoveryErrors();
  await agentRepo().onAlarm();
  await expect
    .poll(retryErrors)
    .toContain('command-delivery-checkpoint-invalid');
  expect((await state()).pending).toMatchObject([
    { agentVersion: 2, pushIndex: 1 },
  ]);
  await env.BUCKET.delete(admissionFault);
  vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
  await agentRepo().onAlarm();
  await expect.poll(async () => (await state()).pending).toEqual([]);
}, 20000);

const sourceMismatch = expect.objectContaining({
  code: 'fanout-source-key-mismatch',
});
it.each([...otherOwners, ['Agent version', { agentVersion: 2 }]] as const)(
  'refuses delivery from a different %s without advancing',
  async (_, changed) => {
    expect((await agentRepo().initialize()).result).toEqual(ready);
    const before = await state();
    const { agentVersion, ...key } = {
      ...ownerKey,
      agentVersion: 1,
      ...changed,
    };
    await runInDurableObject(agentRepo(), repo => {
      expect(() =>
        repo.receiveAgentProjection(key, agentVersion, {
          rows: [],
          lastIndex: 0,
        }),
      ).toThrow(sourceMismatch);
    });
    expect(await state()).toEqual(before);
  },
);

const outcome = {
  _tag: 'Success' as const,
  success: null,
  finalizedAt: new Date(now),
};
const decodeEvaluated = Schema.decodeUnknownSync(
  Schema.toType(EvaluatedServiceCommandSchema),
);
// 1. Lose V1 retirement. 2. Freeze V2 delivery. 3. Retry stale calls. 4. Replay V1 output.
it('keeps the replacement delivery frozen when the predecessor’s evaluation arrives twice', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  // 1 — Reinstall while the catalog still owes V1 a retirement acknowledgement.
  await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  await env.BUCKET.put(rootControl + 'lose-retirement-reply', '');
  Reflect.deleteProperty(agents, expiry.agentName);
  expect(
    (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
      .result,
  ).toMatchObject(success);
  await expect(Promise.resolve(systemRepo().initialize())).rejects.toThrow(
    'lost retirement acknowledgement',
  );

  // 2 — The successor reuses the address and starts a fresh producer.
  Reflect.set(agents, 'service-expiry', serviceExpiryV2);
  const accepted = await fixture().acceptFixtureSystemSpec(
    makeSystemSpec({ system }),
  );
  expect(accepted.result).toMatchObject(success);
  await evictDurableObject(agentRepo());
  expect((await systemRepo().initialize()).result).toMatchObject(success);
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(1);
  await env.BUCKET.put(admissionFault, 'before');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const recoveryErrors = observeAgentRecoveryErrors();
  await agentRepo().onAlarm();
  await expect.poll(recoveryErrors).toContain('admission unavailable');
  const frozen = await state();
  expect(frozen.pending).toMatchObject([{ agentVersion: 2, pushIndex: 1 }]);
  expect(frozen.producer).toBe(1);
  if (frozen.head === undefined) {
    expect.fail('Missing replacement materialization head');
  }
  // 3 — Delayed calls cannot affect the new installation.
  const stale = { agentName: expiry.agentName, agentVersion: 1 };
  const pendingDeployment = {
    _tag: 'Failure',
    failure: { code: 'agent-node-deployment-pending' },
  };
  expect(
    (
      await agentRepo().initialize({
        expectedBinding: { serviceVersion: 1, agentVersion: 1 },
        importAttempt: 1,
      })
    ).result,
  ).toMatchObject(pendingDeployment);
  expect(
    (
      await agentRepo().initialize({
        expectedBinding: null,
        removedAgentVersion: 1,
      })
    ).result,
  ).toMatchObject(pendingDeployment);
  expect((await source().activateAgentVersion(stale)).result).toMatchObject(
    staleProducer,
  );
  const history = ownerHistory();
  await fixture().onAlarm();
  await expect
    .poll(
      async () =>
        (
          await systemRepo().getRepoTableRows({
            tableName: 'pendingServiceAgentRetirements',
          })
        ).result,
    )
    .toMatchObject({ success: { rows: [] } });
  expect((await history.retireAgentSubscription(stale)).result).toMatchObject(
    success,
  );
  expect(
    (
      await history.enrollAgentFromImportedCheckpoint({
        ...stale,
        checkpoint: {
          caughtUpThrough: 0,
          dispositionChainHash: genesisDispositionChainHash(),
        },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'fanout-subscriber-unavailable' },
  });
  expect(await acknowledgedIndex()).toBe(1);
  expect(await state()).toEqual(frozen);

  const serviceIndex = frozen.head.serviceIndex + 1;
  const id = 'cmd_agent-reservations_01925cc0-0000-7000-8000-000000000001';
  const dispositionChainHash = advanceDispositionChainHash({
    previousDispositionChainHash: frozen.head.dispositionChainHash,
    serviceIndex,
    commandId: id,
    outcome,
  });
  // 4 — V1 and V2 both used pushIndex 1. Only the V2 admission reply can clear this delivery.
  const command = decodeEvaluated({
    ...expiry,
    origin: 'scheduled',
    id,
    pushIndex: 1,
    serviceIndex,
    outcome,
    dispositionChainHash,
    operations: [],
  });
  const page = { rows: [command], lastIndex: serviceIndex };

  for (let attempt = 0; attempt < 2; attempt++) {
    expect(
      (await agentRepo().receiveAgentProjection(ownerKey, 2, page)).result,
    ).toMatchObject(success);
    expect(await state()).toMatchObject({
      head: { serviceIndex, dispositionChainHash },
      producer: frozen.producer,
      occurrences: [],
      pending: frozen.pending,
    });
  }
}, 20000);

const describeDelivery = isWorkerdProject('agent-node-service')
  ? describe
  : undefined;

describeDelivery?.('Agent delivery through 43', () => {
  const receive = ServiceAgentRepo.prototype.receiveAgentProjection;
  const deliver = (page: Parameters<typeof receive>[2]) =>
    runInDurableObject(agentRepo(), (repo: ServiceAgentRepo) =>
      receive.call(repo, ownerKey, 1, page),
    );
  const refused = (code: string) => ({ _tag: 'Failure', failure: { code } });

  beforeEach(async () => {
    const repo = agentRepo();
    expect((await repo.initialize()).result).toEqual(ready);
    // Only manual delivery calls the original implementation while automatic fanout is blocked.
    vi.spyOn(
      ServiceAgentRepo.prototype,
      'receiveAgentProjection',
    ).mockRejectedValue(new Error('hold automatic delivery'));
    for (let index = 1; index <= 43; index++) {
      const payload = JSON.stringify({
        ...reservation,
        action: index === 1 ? 'create' : 'update',
        expiresAt: index <= 40 ? now + index : now + (index - 40) * 1000,
      });
      await source().executeDirectCommand({
        command: { ...change, payload },
      });
    }
    const owner = await Effect.runPromise(
      getServiceVersionRepo({ key: ownerKey }),
    );
    // The terminal branch read publishes evaluated commands before returning.
    expect((await owner.readPage(null, 43)).result).toMatchObject({
      success: { checkpoint: { caughtUpThrough: 43 } },
    });
    expect(await ownerTip()).toBe(43);
    const { prefix } = await readAgentInputPages(ownerHistory());
    expect((await deliver(prefix)).result).toMatchObject(success);
    expect((await state()).head?.serviceIndex).toBe(40);
    schedule.attempts = [];
  });

  it('rejects malformed pages before committing their first change', async () => {
    const input = agentInputFixture(agentRepo(), 'serviceIndex');
    const before = await input.read();
    const { page } = await readAgentInputPages(ownerHistory());
    const [first, second, last] = page.rows;
    if (!first || !second || !last) expect.fail('Missing evaluated suffix');
    const conflict = {
      ...second,
      dispositionChainHash: first.dispositionChainHash,
    };
    for (const [name, delivery, code] of [
      [
        'missing predecessor',
        { ...page, rows: [second, last] },
        'session-replay-gap',
      ],
      ['internal gap', { ...page, rows: [first, last] }, 'session-replay-gap'],
      ['past the tip', { ...page, lastIndex: 42 }, 'agent-node-page-invalid'],
      [
        'wrong successor hash',
        { ...page, rows: [first, conflict, last] },
        'projection-disposition-chain-hash-mismatch',
      ],
    ] as const) {
      expect((await deliver(delivery)).result, name).toMatchObject(
        refused(code),
      );
      expect(await input.read(), name).toEqual(before);
    }
  });

  it('acknowledges smaller archive pages after losing the reply through 43', async () => {
    const input = agentInputFixture(agentRepo(), 'serviceIndex');
    const { page } = await readAgentInputPages(ownerHistory());
    const [first, second, last] = page.rows;
    if (!first || !second || !last) expect.fail('Missing evaluated suffix');
    expect(page.lastIndex).toBe(43);
    expect((await deliver(page)).result).toMatchObject(success);
    const committed = await input.read();
    expect(committed.head).toMatchObject({ serviceIndex: 43 });
    schedule.attempts = [];

    // Archive rollover can split a previously delivered page before our head.
    const conflict = {
      ...last,
      dispositionChainHash: second.dispositionChainHash,
    };
    for (const [name, rows, expected] of [
      ['archived 41', [first], success],
      ['repeated index', [first, first], refused('session-replay-gap')],
      [
        'conflicting 43',
        [second, conflict],
        refused('agent-node-checkpoint-conflict'),
      ],
      ['remaining 42 and 43', [second, last], success],
    ] as const) {
      expect((await deliver({ ...page, rows })).result, name).toMatchObject(
        expected,
      );
      expect(await input.read(), name).toEqual(committed);
      expect(schedule.attempts, name).toEqual([]);
    }
  });

  it('retries a storage failure at 42 from the verified prefix', async () => {
    const { page } = await readAgentInputPages(ownerHistory());
    const input = agentInputFixture(agentRepo(), 'serviceIndex');
    await input.rejectCheckpoint();
    await expect(Promise.resolve(deliver(page))).rejects.toThrow(
      'materializationHead',
    );
    await input.restoreCheckpoint();
    const committed = await input.read();
    expect(committed).toMatchObject({
      head: {
        serviceIndex: 41,
        dispositionChainHash: page.rows[0]!.dispositionChainHash,
      },
      occurrences: [{ resourceId: 'arv_1', dueAt: now + 1000 }],
      rows: [{ id: 'arv_1', expiresAt: now + 1000 }],
    });
    const conflict = {
      ...page.rows[0]!,
      dispositionChainHash: page.rows[1]!.dispositionChainHash,
    };
    expect(
      (
        await deliver({
          ...page,
          rows: [conflict, ...page.rows.slice(1)],
        })
      ).result,
    ).toMatchObject(refused('agent-node-checkpoint-conflict'));
    expect(await input.read()).toEqual(committed);

    expect((await deliver(page)).result).toMatchObject(success);
    expect(schedule.attempts).toEqual([
      now + 1000,
      now + 2000,
      now + 2000,
      now + 3000,
    ]);
    expect(await input.read()).toMatchObject({
      head: {
        serviceIndex: 43,
        dispositionChainHash: page.rows[2]!.dispositionChainHash,
      },
      occurrences: [{ resourceId: 'arv_1', dueAt: now + 3000 }],
      rows: [{ id: 'arv_1', expiresAt: now + 3000 }],
    });
  });

  it('stops live input at 42 and retires independently of the producer', async () => {
    const repo = agentRepo();
    const history = ownerHistory();
    const { page } = await readAgentInputPages(history);
    const input = agentInputFixture(repo, 'serviceIndex');
    const stopped = refused('agent-input-stopped');
    // Freeze the occurrence at 40 before a different deadline commits at 41.
    await env.BUCKET.put(admissionFault, 'before');
    vi.mocked(Date.now).mockReturnValue(now + 40);
    const recoveryErrors = observeAgentRecoveryErrors();
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    await expect.poll(recoveryErrors).toContain('admission unavailable');
    const frozen = (await state()).pending;
    expect(frozen).toMatchObject([{ pushIndex: 1 }]);

    await env.BUCKET.put('agent-test/lose-retirement', '');
    const log = vi.spyOn(console, 'error');
    schedule.failAt = now + 2000;
    {
      expect((await deliver(page)).result).toMatchObject(stopped);
      schedule.failAt = null;
      const diagnostic = {
        ...agentKey(),
        serviceIndex: 42,
        commandName: expiry.commandName,
        resourceId: 'arv_1',
        message: expect.stringContaining('Invalid reservation deadline'),
      };
      const committed = await input.read();
      expect(committed).toMatchObject({
        head: {
          serviceIndex: 41,
          dispositionChainHash: page.rows[0]!.dispositionChainHash,
        },
        occurrences: [{ resourceId: 'arv_1', dueAt: reservation.expiresAt }],
        rows: [{ id: 'arv_1', expiresAt: reservation.expiresAt }],
      });
      expect(log).toHaveBeenCalledWith(
        '[zerospin] Agent input stopped',
        diagnostic,
      );
      expect(JSON.parse(committed.initialization!.inputFailure!)).toEqual(
        diagnostic,
      );
      expect((await deliver(page)).result).toMatchObject(stopped);
      expect(await input.read()).toEqual(committed);
      expect((await state()).pending).toEqual(frozen);
    }
    vi.mocked(ServiceAgentRepo.prototype.receiveAgentProjection).mockRestore();

    // The lost retirement reply cannot prevent either occurrence from draining.
    await env.BUCKET.delete(admissionFault);
    vi.mocked(Date.now).mockReturnValue(now + 1040);
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    await expect
      .poll(async () => (await env.BUCKET.get('agent-test/retired'))?.json())
      .toEqual(agentKey());
    expect(await acknowledgedIndex()).toBeUndefined();
    await expect
      .poll(() => state())
      .toMatchObject({
        initialization: { retirementPending: true },
        head: { serviceIndex: 41 },
        producer: 2,
        occurrences: [],
        pending: [],
      });
    expect(await input.read()).toMatchObject({
      rows: [{ id: 'arv_1', expiresAt: reservation.expiresAt }],
      staged: [],
    });
    await env.BUCKET.delete('agent-test/lose-retirement');
    await evictDurableObject(repo);
    expect(
      (
        await repo.initialize({
          expectedBinding: { serviceVersion: 1, agentVersion: 1 },
          importAttempt: 1,
        })
      ).result,
    ).toEqual(ready);
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    await expect
      .poll(() => state())
      .toMatchObject({ initialization: { retirementPending: false } });
    {
      expect(
        (await repo.receiveAgentProjection(ownerKey, 1, page)).result,
      ).toMatchObject(stopped);
      expect(schedule.attempts).toEqual([now + 1000, now + 2000]);
    }
    // Redeploy the same version alongside a second subscriber. Only the latter
    // and the retained release's Actor should advance with the next update.
    await expect.poll(ownerTip).toBe(45);
    const name = 'additional-expiry';
    Reflect.set(agents, name, { ...agent, agentName: name });
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
    expect((await systemRepo().initialize()).result).toMatchObject(initialized);
    const sibling = agentRepo(name);
    expect((await sibling.initialize()).result).toEqual(ready);
    const actor = env.AGENT_TEST_SERVICE_ACTOR_V2.getByName(
      Effect.runSync(
        serviceActorVersionRepoNameUtils.makeName({
          ...ownerKey,
          serviceVersion: 2,
          actorName: 'operator',
          actorVersion: 1,
          identity: { userId: 'one' },
        }),
      ),
    );
    expect((await actor.awaitStartup()).result).toMatchObject(success);
    await actor.onAlarm();
    await expect
      .poll(async () => (await actor.getInitializationStatus()).result)
      .toMatchObject({ success: { status: 'ready' } });
    const payload = JSON.stringify({
      ...reservation,
      action: 'update',
      expiresAt: now + 9000,
    });
    await source().executeDirectCommand({
      command: { ...change, payload },
    });
    await expect.poll(ownerTip).toBe(46);
    await history.onAlarm();
    await source().onAlarm();
    const actorHistory = env.AGENT_TEST_SERVICE_HISTORY_V2.getByName(
      Effect.runSync(
        serviceVersionChainNameUtils.makeName({
          ...ownerKey,
          serviceVersion: 2,
        }),
      ),
    );
    await expect
      .poll(
        async () =>
          (await actorHistory.getEvaluatedCommandPage({ afterIndex: 45 }))
            .result,
      )
      .toMatchObject({ success: { lastIndex: 46 } });
    await actorHistory.onAlarm();
    await expect
      .poll(() => readMaterializationHead(sibling), { timeout: 4000 })
      .toMatchObject({ serviceIndex: 46 });
    await expect
      .poll(() => readMaterializationHead(actor), { timeout: 4000 })
      .toMatchObject({ serviceIndex: 46 });
    expect((await state()).head?.serviceIndex).toBe(41);
    expect(await acknowledgedIndex()).toBeUndefined();

    Reflect.set(agents, expiry.agentName, serviceExpiryV2);
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
    await evictDurableObject(repo);
    expect((await systemRepo().initialize()).result).toMatchObject(initialized);
    expect(await state()).toMatchObject({
      head: { serviceIndex: 46, agentVersion: 2 },
      initialization: { inputFailure: null, retirementPending: false },
      occurrences: [{ resourceId: 'arv_1', dueAt: now + 9000 }],
    });
  }, 20000);
});

it('resumes a bounded owner delivery after eviction and applies unrelated commands', async () => {
  expect((await agentRepo().initialize()).result).toEqual(ready);
  const producers = [
    expiry,
    { ...expiry, agentName: 'other-expiry' },
    { ...expiry, agentVersion: 2 },
    { ...expiry, serviceVersion: 2 },
  ];
  let previousDispositionChainHash = genesisDispositionChainHash();
  const rows = Array.from({ length: 65 }, (_, offset) => {
    const serviceIndex = offset + 1;
    const id = `cmd_pending_${serviceIndex}`;
    const dispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash,
      serviceIndex,
      commandId: id,
      outcome,
    });
    previousDispositionChainHash = dispositionChainHash;
    const producer = producers[offset];
    return decodeEvaluated({
      ...(producer
        ? { ...producer, origin: 'scheduled', pushIndex: 1 }
        : { ...change, payload: createPayload }),
      id,
      serviceIndex,
      outcome,
      dispositionChainHash,
      operations: [],
    });
  });
  const history = ownerHistory();
  const delivery = vi
    .spyOn(ServiceAgentRepo.prototype, 'receiveAgentProjection')
    .mockRejectedValue(new Error('interrupted delivery'));
  expect(
    (await history.appendEvaluatedCommands({ commands: rows.slice(0, 64) }))
      .result,
  ).toMatchObject(success);
  await history.onAlarm();
  await expect.poll(() => delivery.mock.calls.length).toBeGreaterThan(0);
  expect(delivery.mock.calls[0]![2].rows).toHaveLength(64);
  expect(await acknowledgedIndex()).toBe(0);
  const appended = await history.appendEvaluatedCommands({
    commands: rows.slice(64),
  });
  if (appended.result._tag === 'Failure') {
    expect.fail(JSON.stringify(appended.result.failure));
  }
  await evictDurableObject(agentRepo());
  delivery.mockRestore();
  await history.onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(65);
  expect(await state()).toMatchObject({
    head: {
      serviceIndex: 65,
      dispositionChainHash: previousDispositionChainHash,
    },
    occurrences: [],
    producer: 0,
    pending: [],
  });
}, 20000);

// 1. Install an overdue import. 2. Commit cancellation while the first alarm is running.
it('cancels an overdue import when deletion wins after the alarm reads its deadline', async () => {
  // 1. Leave the overdue occurrence pending.
  await source().executeDirectCommand({
    command: {
      ...change,
      payload: JSON.stringify({ ...reservation, expiresAt: now - 1 }),
    },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  expect((await state()).occurrences).toMatchObject([{ dueAt: now - 1 }]);
  const enqueue = await agentInputFixture(
    agentRepo(),
    'serviceIndex',
  ).pauseEnqueue();
  const alarm = agentRepo().onAlarm();
  try {
    await expect.poll(enqueue.phase).toBe('selected');
    // 2. The committed deletion cancels the scheduled command.
    await source().executeDirectCommand({
      command: {
        ...change,
        payload: JSON.stringify({
          ...reservation,
          action: 'delete',
          expiresAt: now - 1,
        }),
      },
    });
    await expect.poll(ownerTip).toBe(2);
    await ownerHistory().onAlarm();
    await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(2);
  } finally {
    await enqueue.resume();
    await alarm;
  }
  expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
  expect(await state()).toMatchObject({
    head: { serviceIndex: 2 },
    occurrences: [],
    producer: 0,
  });
}, 20000);

// 1. Publish cancellation. 2. Run expiry before delivery. 3. Check the refusal.
it('attempts expiry when the alarm wins before a published cancellation reaches the Agent', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  // 1. Hold the evaluation at the owner while the Agent still sees the original row.
  const publication = vi
    .spyOn(ServiceAgentRepo.prototype, 'receiveAgentProjection')
    .mockRejectedValue(new Error('hold cancellation'));
  await source().executeDirectCommand({
    command: {
      ...change,
      payload: JSON.stringify({ ...reservation, action: 'delete' }),
    },
  });
  await expect.poll(ownerTip).toBe(2);
  await ownerHistory().onAlarm();
  await expect.poll(() => publication.mock.calls.length).toBeGreaterThan(0);
  expect((await state()).head?.serviceIndex).toBe(1);
  // 2. The alarm consumes one occurrence and submits one command.
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await agentRepo().onAlarm();
  await expect
    .poll(() => state())
    .toMatchObject({
      occurrences: [],
      producer: 1,
      pending: [],
      head: { serviceIndex: 1 },
    });
  expect((await rootInputRecords('admission')).objects).toHaveLength(1);
  // 3. The owner sees the earlier cancellation.
  expect(
    (await source().executeCommand({ serviceIndex: 3 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      ...expiry,
      pushIndex: 1,
      outcome: {
        _tag: 'Failure',
        failure: { code: 'reservation-not-selected' },
      },
      operations: [],
    },
  });
  await expect.poll(ownerTip).toBe(3);
  publication.mockRestore();
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(3);
  expect(await state()).toMatchObject({
    head: { serviceIndex: 3 },
    modelRows: [],
    pending: [],
    producer: 1,
  });
}, 20000);

// 1. Break delivery. 2. Run a local wake. 3. Retry the complete suffix.
it.each(['empty page', 'skipped position'])(
  'retries a gap (%s) while a local expiry still runs',
  async fault => {
    await source().executeDirectCommand({
      command: { ...change, payload: createPayload },
    });
    await expect.poll(ownerTip).toBe(1);
    expect((await agentRepo().initialize()).result).toEqual(ready);
    // Leave the complete page on the owner VersionChain for redelivery.
    let failure: string | undefined;
    const receive = ServiceAgentRepo.prototype.receiveAgentProjection;
    const delivery = vi
      .spyOn(ServiceAgentRepo.prototype, 'receiveAgentProjection')
      .mockImplementation(
        async function (this: ServiceAgentRepo, source, agentVersion, page) {
          if (fault === 'skipped position' && page.rows.length < 2) {
            throw new Error('Waiting for both updates');
          }
          const rows = fault === 'empty page' ? [] : page.rows.slice(1);
          const reply = await receive.call(this, source, agentVersion, {
            ...page,
            rows,
          });
          if (reply.result._tag === 'Failure') {
            failure = reply.result.failure.code;
          }
          return reply;
        },
      );
    for (const [reservationId, expiresAt] of [
      ['arv_2', now + 5000],
      ['arv_3', now + 6000],
    ]) {
      const payload = JSON.stringify({
        ...reservation,
        reservationId,
        expiresAt,
      });
      await source().executeDirectCommand({
        command: { ...change, payload },
      });
    }
    await expect.poll(ownerTip).toBe(3);
    await ownerHistory().onAlarm();
    await expect
      .poll(() => failure, { timeout: 4000 })
      .toBe('session-replay-gap');
    expect(await acknowledgedIndex()).toBe(1);
    expect((await state()).head?.serviceIndex).toBe(1);

    // 2. A gap leaves the existing deadline intact.
    vi.mocked(Date.now).mockReturnValue(now + 1000);
    await agentRepo().onAlarm();
    await expect.poll(state).toMatchObject({
      head: { serviceIndex: 1 },
      occurrences: [],
      producer: 1,
      pending: [],
    });
    // 3. Retry from 1 with the newly evaluated command included.
    delivery.mockRestore();
    await expect.poll(ownerTip).toBe(4);
    await ownerHistory().onAlarm();
    await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(4);
    expect(await state()).toMatchObject({
      head: { serviceIndex: 4 },
      pending: [],
      occurrences: [{ resourceId: 'arv_2' }, { resourceId: 'arv_3' }],
    });
  },
  20000,
);

it('keeps a consumed deadline consumed through other edits, and rearms when it changes', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await agentRepo().onAlarm();
  await expect.poll(state).toMatchObject({ producer: 1, pending: [] });
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  for (const edit of [
    { reservationId: 'arv_2', expiresAt: now + 10000 },
    { action: 'update' },
  ]) {
    const payload = JSON.stringify({ ...reservation, ...edit });
    await source().executeDirectCommand({
      command: { ...change, payload },
    });
  }
  await expect.poll(ownerTip).toBe(4);
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(4);
  await agentRepo().onAlarm();
  expect((await state()).occurrences).toEqual([
    {
      commandName: expiry.commandName,
      resourceId: 'arv_2',
      dueAt: now + 10000,
    },
  ]);
  expect((await state()).producer).toBe(1);
  const payload = JSON.stringify({
    ...reservation,
    action: 'update',
    expiresAt: now + 5000,
  });
  await source().executeDirectCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(5);
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(5);
  await agentRepo().onAlarm();
  expect(
    (await state()).occurrences.map(item => [item.resourceId, item.dueAt]),
  ).toEqual([
    ['arv_1', now + 5000],
    ['arv_2', now + 10000],
  ]);
}, 20000);

it('retains a wake and rolls back its command when consumption cannot commit', async () => {
  expect((await agentRepo().initialize()).result).toEqual(ready);
  expect((await state()).head?.serviceIndex).toBe(0);
  const deadline = now + 1000;
  const occurrences = [
    { commandName: expiry.commandName, resourceId: 'arv_1', dueAt: deadline },
  ];
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(1);
  expect(await state()).toMatchObject({
    head: { serviceIndex: 1 },
    occurrences,
  });
  const input = agentInputFixture(agentRepo(), 'serviceIndex');
  await input.rejectDelivery();
  try {
    vi.mocked(Date.now).mockReturnValue(deadline);
    await expect(Promise.resolve(agentRepo().onAlarm())).rejects.toThrow(
      'Failed query: insert into "commandDeliveryOutbox"',
    );
    expect(await state()).toMatchObject({
      occurrences,
      producer: 0,
      pending: [],
    });
    expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
  } finally {
    await input.restoreDelivery();
  }
  vi.mocked(Date.now).mockReturnValue(deadline + 5000);
  await agentRepo().onAlarm();
  await expect
    .poll(() => state())
    .toMatchObject({
      occurrences: [],
      pending: [],
      producer: 1,
    });
  expect(await readRootInputs<IAdmission>('admission')).toMatchObject([
    { pushIndex: 1, command: expiry },
  ]);
}, 20000);

it('persists initialization failure, pauses alarms, and retries through System initialization', async () => {
  const invalid = {
    ...reservation,
    reservationId: 'arv_2',
    expiresAt: now + 3000,
  };
  const log = vi.spyOn(console, 'error');
  schedule.failAt = invalid.expiresAt;
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await source().executeDirectCommand({
    command: { ...change, payload: JSON.stringify(invalid) },
  });
  await expect.poll(ownerTip).toBe(2);
  expect((await systemRepo().initialize()).result).toMatchObject({
    success: [expect.stringContaining('service-expiry')],
  });
  expect(await state()).toMatchObject({
    initialization: { status: 'initializationFailed' },
    occurrences: [],
    head: undefined,
    modelRows: [],
    producer: 0,
  });
  expect(await acknowledgedIndex()).toBeUndefined();
  expect(await tableRows('agentNodeProducers')).toEqual([]);
  const failed = await state();
  const diagnostic = JSON.parse(failed.initialization!.inputFailure!);
  expect(diagnostic).toEqual({
    ...agentKey(),
    commandName: expiry.commandName,
    resourceId: invalid.reservationId,
    serviceIndex: 2,
    message: expect.stringContaining('Invalid reservation deadline'),
  });
  expect(log).toHaveBeenCalledWith(
    '[zerospin] Agent import failed',
    diagnostic,
  );
  expect(failed.initialization?.retirementPending).toBe(false);
  // The owner may already have requested an import before System initialization.
  // Once this attempt fails, only an explicit retry may run dueAt again.
  log.mockClear();
  const expectedBinding = { serviceVersion: 1, agentVersion: 1 };
  for (const request of [
    { expectedBinding, importAttempt: 12.5 },
    { importAttempt: 1 },
    { expectedBinding, removedAgentVersion: 1 },
    { expectedBinding: null, removedAgentVersion: 1, importAttempt: 1 },
  ]) {
    const malformed = await agentRepo().initialize(request);
    expect(malformed.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'agent-initialization-request-invalid' },
    });
    expect(await state()).toEqual(failed);
  }
  await source().executeDirectCommand({
    command: {
      ...change,
      payload: JSON.stringify({
        ...invalid,
        action: 'update',
        expiresAt: now + 2000,
      }),
    },
  });
  await expect.poll(ownerTip).toBe(3);
  await evictDurableObject(agentRepo());
  await agentRepo().onAlarm();
  expect(await state()).toEqual(failed);
  expect(log).not.toHaveBeenCalledWith(
    '[zerospin] Agent import failed',
    expect.anything(),
  );
  expect((await systemRepo().initialize()).result).toEqual(initialized);
  expect(await state()).toMatchObject({
    initialization: { status: 'ready', inputFailure: null, error: null },
    occurrences: [
      { resourceId: 'arv_1', dueAt: reservation.expiresAt },
      { resourceId: 'arv_2', dueAt: now + 2000 },
    ],
    head: { serviceIndex: 3 },
  });
}, 20000);

// 1. Hold the first reply. 2. Wake again and initialize. 3. Release and drain.
it('freezes the next deadline while the first admission reply is held', async () => {
  const repo = agentRepo();
  for (const [reservationId, expiresAt] of [
    ['arv_1', now + 1000],
    ['arv_2', now + 1250],
  ] as const) {
    await source().executeDirectCommand({
      command: {
        ...change,
        payload: JSON.stringify({ ...reservation, reservationId, expiresAt }),
      },
    });
  }
  await expect.poll(ownerTip).toBe(2);
  expect((await repo.initialize()).result).toEqual(ready);
  // 1 — ServiceChain commits position 1 but withholds its acknowledgement.
  // Publication arms its own immediate alarm. Hold execution so the only
  // competing sources here are the pending outbox and the next deadline.
  await env.BUCKET.put('agent-test/pause-execution', '');
  await env.BUCKET.put(admissionFault, 'hold');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  let returned = false;
  const firstWake = repo.onAlarm().then(() => {
    returned = true;
  });
  try {
    await expect
      .poll(async () =>
        (await env.BUCKET.get(rootControl + 'admitted'))?.json(),
      )
      .toEqual({
        agentVersion: 1,
        acknowledgedPushIndex: 1,
      });
    const first = await firstAdmission();
    expect(first).toMatchObject({ pushIndex: 1, command: expiry });
    const alarm = () =>
      runInDurableObject(repo, (_, ctx) => ctx.storage.getAlarm());
    await expect.poll(() => returned).toBe(true);
    expect(await alarm()).toBe(now + 1250);
    // 2 — Neither the next wake nor initialization needs the first reply.
    vi.mocked(Date.now).mockReturnValue(now + 1250);
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    expect((await repo.initialize()).result).toEqual(ready);
    expect(await state()).toMatchObject({
      producer: 2,
      pending: [
        { pushIndex: 1, payload: expiry.payload },
        {
          pushIndex: 2,
          payload: JSON.stringify({ resourceId: 'arv_2', dueAt: now + 1250 }),
        },
      ],
      occurrences: [],
    });
    expect(await alarm()).not.toBeNull();
    await repo.onAlarm();
    expect(await readRootInputs<IAdmission>('admission')).toEqual([first]);
  } finally {
    // 3 — After release, each position has exactly one submission.
    await env.BUCKET.delete(admissionFault);
    await env.BUCKET.delete('agent-test/pause-execution');
    await firstWake;
  }
  await expect.poll(async () => (await state()).pending).toEqual([]);
  expect(
    (await readRootInputs<IAdmission>('admission'))
      .map(input => input.pushIndex)
      .sort(),
  ).toEqual([1, 2]);
}, 20000);

it('resumes a Service Agent with a frozen delivery and a future deadline', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await source().executeDirectCommand({
    command: {
      ...change,
      payload: JSON.stringify({
        ...reservation,
        reservationId: 'arv_2',
        expiresAt: now + 2000,
      }),
    },
  });
  await expect.poll(ownerTip).toBe(2);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  await env.BUCKET.put(admissionFault, 'before');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const recoveryErrors = observeAgentRecoveryErrors();
  await agentRepo().onAlarm();
  await expect.poll(recoveryErrors).toContain('admission unavailable');
  const installed = await state();
  const offered = await firstAdmission();
  expect(installed.occurrences).toMatchObject([{ resourceId: 'arv_2' }]);
  expect(installed.pending[0]).not.toHaveProperty('id');
  expect(installed.pending).toMatchObject([{ pushIndex: offered.pushIndex }]);

  // A second dispatch during cooldown cannot launch another background task.
  await runInDurableObject(agentRepo(), async (instance, ctx) => {
    const background = vi.spyOn(ctx, 'waitUntil');
    await instance.onAlarm();
    expect(background).not.toHaveBeenCalled();
  });
  expect(await readRootInputs<IAdmission>('admission')).toEqual([offered]);
  schedule.disabled = true;
  await evictDurableObject(agentRepo());
  expect(await state()).toEqual(installed);
  await env.BUCKET.delete(admissionFault);
  await clearRootInputs('admission');
  expect(await runDurableObjectAlarm(agentRepo())).toBe(true);
  await expect.poll(async () => (await state()).pending).toEqual([]);
  expect(await readRootInputs<IAdmission>('admission')).toEqual([offered]);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  expect(await state()).toMatchObject({
    initialization: installed.initialization,
    occurrences: installed.occurrences,
    pending: [],
  });
}, 20000);

it('rechecks the Agent migration ledger after preflight without repairing incompatible storage', async () => {
  expect((await agentRepo().initialize()).result).toEqual(ready);
  await runInDurableObject(agentRepo(), async ({ db }, ctx) => {
    const activation = {
      ctx,
      db,
      dbConfig: serviceAgentRepoDbConfig,
      readMaterializedTables: readAgentMaterializedTables,
      migrations: repoConfig.migrations,
      isBootstrapped: false,
    };
    await Effect.runPromise(preflightRepoStorage(activation));
    db.run(
      sql`UPDATE applied_migrations SET definitionChecksum = 'unexpected'`,
    );
    const readStorage = () => ({
      schema: db.all(sql`SELECT sql FROM sqlite_schema ORDER BY name`),
      ledger: db.all(sql`SELECT * FROM applied_migrations`),
      changes: db.get(sql`SELECT total_changes()`),
    });
    const before = readStorage();
    const result = await Effect.runPromise(
      initializeMigratableSchema(activation).pipe(Effect.result),
    );
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'migratable-do-repo-history-invalid' },
    });
    expect(readStorage()).toEqual(before);
  });
}, 20000);

it.each(['retained owner', 'schedule fields', 'removed version'])(
  'refuses a reused Agent version during preflight and registration (%s)',
  async change => {
    const catalog = systemRepo();
    expect((await catalog.initialize()).result).toEqual(initialized);
    const original = makeSystemSpec({ system });
    const schedule = agent.commandSchedules.expireServiceReservation;
    if (change === 'removed version') {
      Reflect.deleteProperty(agents, agent.agentName);
      expect(
        (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
          .result,
      ).toMatchObject(success);
      expect((await catalog.initialize()).result).toEqual(initialized);
    } else {
      Reflect.set(
        agents,
        agent.agentName,
        change === 'retained owner'
          ? { ...agent, serviceVersion: 2 }
          : {
              ...agent,
              commandSchedules: {
                expireServiceReservation: {
                  ...schedule,
                  fields: ['expiresAt', 'updatedAt'],
                },
              },
            },
      );
    }
    const candidate =
      change === 'removed version' ? original : makeSystemSpec({ system });
    const serving = (await catalog.getAcceptedSystemSpec()).result;
    const installation = await state();
    const refused = {
      _tag: 'Failure',
      failure: { code: 'system-spec-version-mismatch' },
    };
    expect((await catalog.preflightDeployment(candidate)).result).toMatchObject(
      refused,
    );
    expect(
      (await catalog.registerSystemSpec({ spec: candidate })).result,
    ).toMatchObject(refused);
    expect((await catalog.getAcceptedSystemSpec()).result).toEqual(serving);
    expect(await state()).toEqual(installation);
  },
);

it('keeps an unreachable Agent storage RPC retryable before catalog writes', async () => {
  expect((await agentRepo().initialize()).result).toEqual(ready);
  const catalog = systemRepo();
  const serving = await catalog.getAcceptedSystemSpec();
  Reflect.set(agents, 'service-expiry', serviceExpiryV2);
  const candidate = makeSystemSpec({ system });
  vi.spyOn(ServiceAgentRepo.prototype, 'preflightStorage')
    .mockRejectedValueOnce(new Error('Agent unreachable'))
    .mockRejectedValueOnce(new Error('Agent unreachable'));

  await expect(
    Promise.resolve(catalog.preflightDeployment(candidate)),
  ).rejects.toThrow('Agent unreachable');
  await expect(
    Promise.resolve(catalog.registerSystemSpec({ spec: candidate })),
  ).rejects.toThrow('Agent unreachable');
  expect((await catalog.getAcceptedSystemSpec()).result).toEqual(
    serving.result,
  );
  expect((await catalog.preflightDeployment(candidate)).result).toMatchObject(
    success,
  );
});

it('preserves a failed Agent migration ledger read during preflight', async () => {
  expect((await agentRepo().initialize()).result).toEqual(ready);
  const catalog = systemRepo();
  const spec = makeSystemSpec({ system });
  const error = makeZerospinError('migratable-do-repo-ledger-failed');
  vi.spyOn(
    ServiceAgentRepo.prototype,
    'preflightStorage',
  ).mockResolvedValueOnce(
    await Effect.runPromise(makeWorkerRpcEnvelope(Effect.fail(error))),
  );

  expect((await catalog.preflightDeployment(spec)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: error.code },
  });
  expect((await catalog.preflightDeployment(spec)).result).toMatchObject(
    success,
  );
});

it.each([
  { fault: 'empty result', response: { result: {} } },
  {
    fault: 'unknown tag',
    response: { result: { _tag: 'Pending' }, telemetry: emptyTelemetryBatch() },
  },
  {
    fault: 'missing telemetry',
    response: { result: { _tag: 'Success', success: undefined } },
  },
  {
    fault: 'missing success value',
    response: { result: { _tag: 'Success' }, telemetry: emptyTelemetryBatch() },
  },
  {
    fault: 'non-void success',
    response: {
      result: { _tag: 'Success', success: null },
      telemetry: emptyTelemetryBatch(),
    },
    detail: 'an invalid preflightStorage success value',
  },
])(
  'refuses an invalid Agent storage reply ($fault) before catalog writes',
  async ({
    response,
    detail = makeZerospinError('rpc-envelope-invalid').message,
  }) => {
    const repo = agentRepo();
    expect((await repo.initialize()).result).toEqual(ready);
    const catalog = systemRepo();
    const serving = makeSystemSpec({ system });
    Reflect.set(agents, 'service-expiry', serviceExpiryV2);
    const candidate = makeSystemSpec({ system });
    const accepted = await catalog.getRepoTableRows({
      tableName: 'acceptedSystemSpecs',
    });
    expect(accepted.result).toMatchObject(success);

    // Corrupt the reply in the Agent isolate so SystemRepo reads it over real RPC.
    const rpc: { preflightStorage(): Promise<unknown> } =
      ServiceAgentRepo.prototype;
    const preflight = vi
      .spyOn(rpc, 'preflightStorage')
      .mockResolvedValue(response);
    const refusal = {
      _tag: 'Failure',
      failure: {
        code: 'system-worker-storage-layout-incompatible',
        message: expect.stringContaining(repo.id.name + ' reported ' + detail),
      },
    };
    expect((await catalog.preflightDeployment(candidate)).result).toMatchObject(
      refusal,
    );
    expect(
      (await catalog.registerSystemSpec({ spec: candidate })).result,
    ).toMatchObject(refusal);
    expect(preflight).toHaveBeenCalledTimes(2);
    expect((await catalog.getAcceptedSystemSpec()).result).toMatchObject({
      success: { hash: serving.hash },
    });
    expect(
      (await catalog.getRepoTableRows({ tableName: 'acceptedSystemSpecs' }))
        .result,
    ).toEqual(accepted.result);
  },
);

it.each(['replace', 'reinstall'] as const)(
  'refuses a changed catalog when a registered Agent has incompatible storage (%s)',
  { meta: { manualCatalogAlarms: true } },
  async transition => {
    expect((await agentRepo().initialize()).result).toEqual(ready);
    const catalog = systemRepo();
    if (transition === 'reinstall') {
      Reflect.deleteProperty(agents, 'service-expiry');
      expect(
        (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
          .result,
      ).toMatchObject(success);
      expect((await catalog.initialize()).result).toMatchObject(success);
      expect((await state()).initialization).toMatchObject({
        status: 'stopped',
      });
    }
    const serving = makeSystemSpec({ system });
    Reflect.set(agents, 'service-expiry', serviceExpiryV2);
    const candidate = makeSystemSpec({ system });
    await evictDurableObject(agentRepo());
    await clearRootInputs('registration');
    expect((await catalog.preflightDeployment(candidate)).result).toMatchObject(
      success,
    );
    expect(await readRootInputs<IRegistration>('registration')).toEqual([]);

    await runInDurableObject(agentRepo(), ({ db }) => {
      db.run(
        sql`ALTER TABLE producerPosition ADD COLUMN unknownCounter INTEGER`,
      );
    });
    const conflict = {
      _tag: 'Failure',
      failure: {
        code: 'system-worker-storage-layout-incompatible',
        message: expect.stringContaining('producerPosition'),
      },
    };
    expect((await catalog.preflightDeployment(candidate)).result).toMatchObject(
      conflict,
    );
    expect(
      (await catalog.registerSystemSpec({ spec: candidate })).result,
    ).toMatchObject(conflict);
    expect((await catalog.getAcceptedSystemSpec()).result).toMatchObject({
      success: { hash: serving.hash },
    });
    expect(await readRootInputs<IRegistration>('registration')).toEqual([]);
  },
);

it(
  'refuses an unsupported retained Agent layout before contacting the System catalog',
  { meta: { manualCatalogAlarms: true }, timeout: 20000 },
  async () => {
    expect((await agentRepo().initialize()).result).toEqual(ready);
    expect(
      (await readRootInputs<IRegistration>('registration')).some(
        ({ registration }) => registration.repoType === 'ServiceAgentRepo',
      ),
    ).toBe(true);

    await evictDurableObject(agentRepo());
    await runInDurableObject(agentRepo(), async (installed, ctx) => {
      const { db } = installed;
      db.run(
        sql`ALTER TABLE producerPosition ADD COLUMN unknownCounter INTEGER`,
      );
      await clearRootInputs('registration');
      let startup: Promise<unknown> | undefined;
      vi.spyOn(ctx, 'blockConcurrencyWhile').mockImplementation(callback => {
        const pending = callback();
        void pending.catch(() => {});
        startup = pending;
        return pending;
      });
      const cold = Reflect.construct(
        ServiceAgentRepo,
        [ctx, env],
        installed.constructor,
      );
      void cold.awaitStartup().catch(() => {});
      await expect(startup).rejects.toThrow(
        'Database table "producerPosition" differs from its declaration: column count differs',
      );
      expect(await readRootInputs<IRegistration>('registration')).toEqual([]);
      expect(
        db.all(
          sql`SELECT migrationId FROM applied_migrations ORDER BY migrationId`,
        ),
      ).toEqual([{ migrationId: 0 }]);
      expect(db.all(sql`SELECT unknownCounter FROM producerPosition`)).toEqual(
        [],
      );
    });
  },
);

it('resumes the frozen delivery after redeploy without rearming its consumed wake', async () => {
  const catalog = systemRepo();
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  await env.BUCKET.put(admissionFault, 'after');
  const publication = vi
    .spyOn(ServiceAgentRepo.prototype, 'receiveAgentProjection')
    .mockRejectedValue(new Error('pause Agent publication'));
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const recoveryErrors = observeAgentRecoveryErrors();
  await agentRepo().onAlarm();
  await expect
    .poll(recoveryErrors)
    .toContain('admission acknowledgement interrupted');
  const frozen = await state();
  const offered = await firstAdmission();
  expect(frozen.occurrences).toEqual([]);
  expect(frozen.pending).toMatchObject([
    {
      pushIndex: 1,
      agentVersion: frozen.initialization!.agentVersion,
    },
  ]);

  expect(offered.command).toEqual(expiry);
  expect(frozen.producer).toBe(offered.pushIndex);
  expect((await catalog.initialize()).result).toEqual(initialized);
  const cursor = await acknowledgedIndex();
  await evictDurableObject(agentRepo());
  expect(
    (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
      .result,
  ).toMatchObject(success);
  const initialize = vi.spyOn(ServiceAgentRepo.prototype, 'initialize');
  expect((await catalog.initialize()).result).toEqual(initialized);
  expect(initialize).not.toHaveBeenCalled();
  expect(await acknowledgedIndex()).toBe(cursor);
  expect(await state()).toEqual(frozen);
  publication.mockRestore();

  // Publication can arrive after the Chain committed admission but before the Agent heard its reply.
  expect((await source().executeCommand({ serviceIndex: 2 })).result._tag).toBe(
    'Success',
  );
  await expect.poll(ownerTip).toBe(2);
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(2);
  const retryErrors = observeAgentRecoveryErrors();
  await agentRepo().onAlarm();
  await expect
    .poll(retryErrors)
    .toContain('admission acknowledgement interrupted');
  const published = await state();
  expect(published.head?.serviceIndex).toBe(2);
  expect(published.occurrences).toEqual([]);
  expect(published.pending).toEqual(frozen.pending);
  await env.BUCKET.delete(admissionFault);
  await clearRootInputs('admission');
  expect((await agentRepo().initialize()).result).toEqual(ready);
  expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
  vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
  await agentRepo().onAlarm();
  await expect.poll(async () => (await state()).pending).toEqual([]);
  expect(await readRootInputs<IAdmission>('admission')).toEqual([offered]);
  const resumed = await state();
  expect(resumed.initialization).toEqual(frozen.initialization);
  expect(resumed.producer).toBe(1);
  expect(resumed.occurrences).toEqual([]);
  expect(resumed.pending).toEqual([]);
  expect(await commandAt(2)).toMatchObject({
    id: expect.stringMatching(commandId),
    pushIndex: offered.pushIndex,
  });
  expect(await commandAt(3)).toBeNull();

  // The newer owner replays the V1 command independently of the pinned Agent.
  const newer = await Effect.runPromise(
    getServiceVersionChain({ key: { ...ownerKey, serviceVersion: 2 } }),
  );
  await source().onAlarm();
  await expect
    .poll(
      async () =>
        (await newer.getEvaluatedCommandPage({ afterIndex: 1 })).result,
    )
    .toMatchObject({ success: { lastIndex: 2, rows: [{ serviceIndex: 2 }] } });
  expect((await state()).head).toMatchObject({
    serviceVersion: 1,
    serviceIndex: 2,
  });

  // The owner left the deadline unchanged. A replacement imports and consumes it afresh.
  Reflect.set(agents, agent.agentName, serviceExpiryV2);
  expect(
    (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
      .result,
  ).toMatchObject(success);
  await evictDurableObject(agentRepo());
  expect((await catalog.initialize()).result).toEqual(initialized);
  await agentRepo().onAlarm();
  await expect
    .poll(() => commandAt(3))
    .toMatchObject({
      ...expiry,
      agentVersion: 2,
      pushIndex: 1,
    });
}, 20000);

// 1. Interrupt delivery. 2. Change selection. 3. Recover retirement. 4. Check V2 isolation.
it.each([
  {
    transition: 'replace',
    fault: 'before',
    tip: 2,
    binding: { serviceVersion: 2, agentVersion: 2 },
    secondCommandOrigin: 'direct',
  },
  {
    transition: 'remove',
    fault: 'after',
    tip: 3,
    binding: null,
    secondCommandOrigin: 'scheduled',
  },
] as const)(
  '$transition abandons the old installation and fences delayed admissions',
  async ({ fault, tip, binding, secondCommandOrigin }) => {
    const removed = binding === null;
    await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
    await source().executeDirectCommand({
      command: { ...change, payload: createPayload },
    });
    await expect.poll(ownerTip).toBe(1);
    expect((await agentRepo().initialize()).result).toEqual(ready);
    // 1 — Retain the original push.
    await env.BUCKET.put(admissionFault, fault);
    vi.mocked(Date.now).mockReturnValue(now + 1000);
    const recoveryErrors = observeAgentRecoveryErrors();
    await agentRepo().onAlarm();
    await expect
      .poll(recoveryErrors)
      .toContain(
        fault === 'before'
          ? 'admission unavailable'
          : 'admission acknowledgement interrupted',
      );
    const old = await firstAdmission();
    expect((await state()).pending).toHaveLength(1);
    // A future deadline lets us observe installation separately from new delivery.
    await source().executeDirectCommand({
      command: {
        ...change,
        payload: JSON.stringify({
          ...reservation,
          action: 'update',
          expiresAt: now + 10000,
        }),
      },
    });
    await expect.poll(ownerTip).toBe(tip);
    await clearRootInputs('admission');
    // 2 — Switch the owner binding or remove the Agent.
    // 3 — Check local cleanup or failed replacement before another import.
    if (removed) {
      Reflect.deleteProperty(agents, 'service-expiry');
    } else {
      Reflect.set(agents, 'service-expiry', { ...serviceExpiryV2, ...binding });
    }

    expect(
      (await agentRepo().initialize({ expectedBinding: binding })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'agent-node-deployment-pending' },
    });
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
    // The old push is covered after removal registration, fresh after replacement
    // registration. Both are admissible until this Chain commits its local transition.
    await env.BUCKET.delete(admissionFault);
    expect(
      (await source().admitFromServiceAgentNode(old)).result,
    ).toMatchObject({ success: { agentVersion: 1, acknowledgedPushIndex: 1 } });
    await clearRootInputs('admission');
    schedule.failAt = removed ? null : now + 10000;
    await evictDurableObject(agentRepo());
    const firstInstall = await systemRepo().initialize();
    expect(firstInstall.result).toEqual({
      _tag: 'Success',
      success: removed ? [] : [expect.stringContaining('service-expiry')],
    });
    if (removed) {
      expect(
        (await source().admitFromServiceAgentNode(old)).result,
      ).toMatchObject(staleProducer);
      await clearRootInputs('admission');
      expect(await state()).toMatchObject({
        pending: [],
        initialization: { status: 'stopped' },
        occurrences: [],
      });
      await evictDurableObject(agentRepo());
      await agentRepo().onAlarm();
      expect(
        await runInDurableObject(agentRepo(), (_, ctx) =>
          ctx.storage.getAlarm(),
        ),
      ).toBeNull();
      expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
      Reflect.set(agents, 'service-expiry', serviceExpiryV2);
      expect(
        (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
          .result,
      ).toMatchObject(success);
    } else {
      const { initialization: failed, pending } = await state();
      expect(failed?.status).toBe('initializationFailed');
      expect(pending).toEqual([]);
      // Retire the V1 owner's cursor even while the V2 import is paused.
      await env.BUCKET.put('agent-test/lose-retirement', '');
      await fixture().onAlarm();
      await expect
        .poll(async () => (await env.BUCKET.get('agent-test/retired'))?.json())
        .toEqual({ ...ownerKey, agentName: expiry.agentName, agentVersion: 1 });
      await evictDurableObject(fixture());
      await env.BUCKET.delete('agent-test/lose-retirement');
      await fixture().onAlarm();
      await expect
        .poll(
          async () =>
            (
              await systemRepo().getRepoTableRows({
                tableName: 'pendingServiceAgentRetirements',
              })
            ).result,
        )
        .toMatchObject({ success: { rows: [] } });
      const staleEnrollment =
        await ownerHistory().enrollAgentFromImportedCheckpoint({
          agentName: expiry.agentName,
          agentVersion: 1,
          checkpoint: {
            caughtUpThrough: 0,
            dispositionChainHash: genesisDispositionChainHash(),
          },
        });
      expect(staleEnrollment.result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'fanout-subscriber-unavailable' },
      });
      expect((await state()).initialization).toEqual(failed);
      expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
      expect(
        (await source().admitFromServiceAgentNode(old)).result,
      ).toMatchObject({
        success: { agentVersion: 1, acknowledgedPushIndex: 1 },
      });
      expect(await readRootInputs<IAdmission>('admission')).toEqual([old]);
      await clearRootInputs('admission');
      schedule.failAt = null;
      await evictDurableObject(agentRepo());
      await agentRepo().onAlarm();
      expect((await state()).initialization).toEqual(failed);
    }
    // 4 — Reinstall and fence late V1 admissions.
    await evictDurableObject(agentRepo());
    expect((await systemRepo().initialize()).result).toEqual(initialized);
    expect((await state()).initialization).toMatchObject({
      status: 'ready',
      agentVersion: 2,
    });
    await agentRepo().onAlarm();
    expect(await state()).toMatchObject({
      modelRows: [{ id: 'arv_1', expiresAt: now + 10000 }],
      occurrences: [
        {
          commandName: expiry.commandName,
          resourceId: 'arv_1',
          dueAt: now + 10000,
        },
      ],
    });
    for (const pushIndex of [1, 2]) {
      expect(
        (await source().admitFromServiceAgentNode({ ...old, pushIndex }))
          .result,
      ).toMatchObject(staleProducer);
    }
    expect((await commandAt(2))?.origin).toBe(secondCommandOrigin);
    await clearRootInputs('admission');
    vi.mocked(Date.now).mockReturnValue(now + 10000);
    await agentRepo().onAlarm();
    await expect.poll(async () => (await state()).pending).toEqual([]);
    const fresh = await firstAdmission();
    expect(fresh).toMatchObject({ pushIndex: 1 });
    expect(fresh.command.agentVersion).toBe(2);
    const stale = { agentName: 'service-expiry', agentVersion: 1 };
    const producers = await tableRows('agentNodeProducers');
    expect((await source().activateAgentVersion(stale)).result).toMatchObject(
      staleProducer,
    );
    expect(await tableRows('agentNodeProducers')).toEqual(producers);
    expect((await source().retireAgentVersion(stale)).result._tag).toBe(
      'Success',
    );
    expect(
      (await source().activateAgentVersion({ ...stale, agentVersion: 2 }))
        .result._tag,
    ).toBe('Success');
    expect(
      (await source().admitFromServiceAgentNode(fresh)).result,
    ).toMatchObject({ success: { agentVersion: 2, acknowledgedPushIndex: 1 } });
    expect((await state()).pending).toEqual([]);
  },
  20000,
);

// 1. Pause enrollment. 2. Exercise the retained grant. 3. Interrupt the Chain reply. 4. Retry.
it.each(['activate', 'remove'] as const)(
  'preserves the exact accepted grant until the Chain can %s the replacement',
  async action => {
    const catalog = systemRepo();
    await env.BUCKET.put('agent-test/manual-catalog-alarms', '');

    const old: IAdmission = {
      source: {
        systemId: ownerKey.systemId,
        ...address,
        agentName: expiry.agentName,
      },
      pushIndex: 1,
      command: { ...expiry },
    };
    expect((await agentRepo().initialize()).result).toEqual(ready);
    Reflect.set(agents, 'service-expiry', serviceExpiryV2);
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
    await evictDurableObject(agentRepo());
    // The requesting test and the paused Durable Object have separate I/O contexts.
    // 1 — Stop V2 before activation.
    const hold = 'agent-test/enrollment';
    const paused = 'agent-test/offered';
    await env.BUCKET.put(hold, 'hold');
    const interrupted = () =>
      catalog.initialize().then(
        reply => reply.result._tag === 'Failure',
        () => true,
      );
    let completed = false;
    const installing = interrupted().finally(() => {
      completed = true;
    });
    try {
      await expect.poll(() => env.BUCKET.head(paused)).not.toBeNull();
      expect(completed).toBe(false);
      // 2 — Check V1 while enrollment is paused.
      // V1's retained grant permits expiry only, even though the owner also exposes changes.
      const denied = await source().admitFromServiceAgentNode({
        ...old,
        command: { ...old.command, ...ungranted },
      });
      expect(denied.result).toMatchObject({
        _tag: 'Failure',
        failure: { code: invalidGrant },
      });
      expect(await tableRows('commands')).toEqual([]);
      expect((await source().admitFromServiceAgentNode(old)).result._tag).toBe(
        'Success',
      );
    } finally {
      await env.BUCKET.put(hold, 'before');
    }
    expect(await installing).toBe(true);
    await env.BUCKET.delete(hold);
    const originalId = (await commandAt(1))?.id;
    expect(originalId).toMatch(commandId);
    // 3 — Exercise both ways to close V1 admission.
    if (action === 'remove') {
      Reflect.deleteProperty(agents, 'service-expiry');
      expect(
        (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
          .result,
      ).toMatchObject(success);
      const retirement = { agentName: expiry.agentName, agentVersion: 2 };
      const gate = 'agent-test/hold-retirement';
      await env.BUCKET.put(gate, '');
      await env.BUCKET.put(rootControl + 'lose-retirement-reply', '');
      completed = false;
      const removing = Promise.resolve(catalog.initialize()).finally(() => {
        completed = true;
      });
      try {
        await expect
          .poll(async () =>
            (await env.BUCKET.get('agent-test/retiring'))?.json(),
          )
          .toEqual(retirement);
        expect(completed).toBe(false);
      } finally {
        await env.BUCKET.delete(gate);
      }
      await expect(removing).rejects.toThrow('lost retirement acknowledgement');
      const activation = await source().activateAgentVersion(retirement);
      expect(activation.result).toMatchObject(staleProducer);
      expect(
        (await source().admitFromServiceAgentNode(old)).result,
      ).toMatchObject(staleProducer);
      // 4 — Recover the removed installation.
      await evictDurableObject(fixture());
      expect((await catalog.initialize()).result).toMatchObject(initialized);
      expect(await state()).toMatchObject({
        initialization: { status: 'stopped', agentVersion: 2 },
        modelRows: [],
        occurrences: [],
        producer: 0,
        pending: [],
      });
      expect((await commandAt(1))?.id).toBe(originalId);
      expect(await commandAt(2)).toBeNull();
      return;
    }
    const fault = rootControl + 'lose-activation-reply';
    await env.BUCKET.put(fault, '');
    // A fresh V1 push passed the Chain's first version check. Hold the
    // owner RPC until V2 activation commits but its acknowledgement is lost.
    await env.BUCKET.put('agent-test/validate-v1', '');
    const validating = source().admitFromServiceAgentNode({
      ...old,
      pushIndex: 2,
    });
    try {
      await expect
        .poll(async () =>
          (await env.BUCKET.get('agent-test/validating'))?.json(),
        )
        .toMatchObject({ agentVersion: 1, pushIndex: 2 });
      expect(await interrupted()).toBe(true);
    } finally {
      await env.BUCKET.delete('agent-test/validate-v1');
    }
    expect((await validating).result).toMatchObject(staleProducer);
    expect(await commandAt(2)).toBeNull();
    expect((await state()).initialization?.status).toBe('activating');
    expect((await state()).occurrences).toEqual([]);
    const first = {
      ...old,
      command: { ...old.command, agentVersion: 2 },
    };
    expect((await source().admitFromServiceAgentNode(first)).result._tag).toBe(
      'Success',
    );
    for (const pushIndex of [1, 2]) {
      expect(
        (await source().admitFromServiceAgentNode({ ...old, pushIndex }))
          .result,
      ).toMatchObject(staleProducer);
    }
    // 4 — Recover the activated installation.
    await env.BUCKET.delete(fault);
    await evictDurableObject(agentRepo());
    await env.BUCKET.put('agent-test/import', 'forbid');
    await env.BUCKET.put('agent-test/enrollment', 'before');
    expect((await catalog.initialize()).result).toMatchObject(initialized);
    const second = { ...first, pushIndex: 2 };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(
        (await source().admitFromServiceAgentNode(second)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { acknowledgedPushIndex: 2 },
      });
    }
    for (const [index, command] of [
      { agentVersion: 1, pushIndex: 1, id: originalId },
      { agentVersion: 2, pushIndex: 1 },
      { agentVersion: 2, pushIndex: 2 },
    ].entries()) {
      const serviceIndex = index + 1;
      expect(await commandAt(serviceIndex)).toMatchObject({
        serviceIndex,
        ...command,
      });
    }
    expect(await commandAt(4)).toBeNull();
  },
  20000,
);
