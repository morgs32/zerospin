import { ServiceAgentNodeRepo } from '@zerospin/agent-worker/AgentNodeRepos';
import { makeServiceAgentWorker } from '@zerospin/agent-worker/makeServiceAgentWorker';
import { makeAgentCommandRef } from '@zerospin/core/agent/makeAgentCommandRef';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData } from '@zerospin/core/system/types';
import type { IRpcEnvelope } from '@zerospin/logger';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  createExecutionContext,
  evictDurableObject,
  reset,
  runInDurableObject,
} from 'cloudflare:test';
import { env, withEnv } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import { getServiceVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { AgentEnrollmentWorker } from '../../src/projection/AgentEnrollmentWorker.ts';
import { readServiceAgentCommandPage } from '../../src/ServiceAgentVersionChain/readServiceAgentHistory.ts';
import { ServiceAgentVersionChain } from '../../src/ServiceAgentVersionChain/ServiceAgentVersionChain.ts';
import { serviceAgentVersionChainNameUtils } from '../../src/ServiceAgentVersionChain/serviceAgentVersionChainName.ts';
import { ServiceAgentVersionRepo } from '../../src/ServiceAgentVersionRepo/ServiceAgentVersionRepo.ts';
import { serviceAgentVersionRepoNameUtils } from '../../src/ServiceAgentVersionRepo/serviceAgentVersionRepoName.ts';
import type { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import { EvaluatedServiceCommandSchema } from '../../src/ServiceVersionChain/evaluatedServiceCommand.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import type { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
import type { changeServiceReservationV1 } from '../declarations/contracts/service/changeServiceReservationV1.ts';
import { testIn } from '../workerdProject.ts';

import {
  resetServiceExpirySelectorState,
  serviceExpirySelectorState as selector,
} from './serviceExpiryControls.ts';
import { serviceExpiryV1 as agent } from './serviceExpiryV1.ts';
import { serviceExpiryV2 } from './serviceExpiryV2.ts';
import { system } from './system.ts';

const it = testIn('agent-node-service');
const testWithSeparateAgentWorker = testIn('agent-node-service-split');

type IAdmission = Parameters<ServiceChain['admitFromServiceAgentNode']>[0];
type IRegistration = Parameters<SystemRepo['registerRepo']>[0];

const rootControl = 'service-agent-test/';
const admissionFault = rootControl + 'admission-fault';
const ownerKey = {
  systemId: getInstanceSystemId(),
  serviceName: 'agent-reservations',
  serviceVersion: 1,
};
const agents = system.services['agent-reservations'].agents;
const agentKey = () => ({
  ...ownerKey,
  agentName: agent.agentName,
  agentVersion: agents['service-expiry'].agentVersion,
});
const agentHistory = () =>
  env.SERVICE_AGENT_VERSION_CHAIN.getByName(
    Effect.runSync(serviceAgentVersionChainNameUtils.makeName(agentKey())),
  );
const now = Date.UTC(2030, 0, 1);
const node = () =>
  env.SERVICE_AGENT_NODE_REPO.getByName(
    `sanr_${getInstanceSystemId()}/agent-reservations/service-expiry`,
  );
const source = () =>
  env.SERVICE_CHAIN.getByName(`sc_${getInstanceSystemId()}/agent-reservations`);
async function awaitOwnerCommandResult(serviceIndex: number) {
  const repo = await Effect.runPromise(
    getServiceVersionRepo({ key: ownerKey }),
  );
  return repo.awaitEvaluatedCommand({ serviceIndex });
}
let position = 0;
beforeEach(async () => {
  await reset();
  resetServiceExpirySelectorState();
  position = 0;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const spec = makeSystemSpec({ system });
  const acceptance = env.AGENT_TEST_SYSTEM_REPO
    ? await env.AGENT_TEST_SYSTEM_REPO.getByName(
        'system',
      ).acceptFixtureSystemSpec(spec)
    : await env.SYSTEM_REPO.getByName('system').registerSystemSpec({
        spec,
      });
  expect(acceptance.result).toMatchObject({ _tag: 'Success' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  resetServiceExpirySelectorState();
  await reset();
});
it('leaves cold Agent history reads idle and arms delivery before subscribing', async () => {
  const history = agentHistory();
  await runInDurableObject(history, async (chain, { storage }) => {
    expect((await chain.getCheckpoint()).result._tag).toBe('Success');
    expect(await storage.getAlarm()).toBeNull();
    const subscribed = await chain.nodeFanout.subscribe({
      ...agentKey(),
      currentIndex: 0,
    });
    expect(subscribed.result._tag).toBe('Success');
    expect(await storage.getAlarm()).toBe(now);
  });
  await history.onAlarm();
  await runInDurableObject(history, async (_, { storage }) => {
    expect(await storage.getAlarm()).toBeNull();
  });
});

it('keeps an old Service Agent history wake pending until the replacement is confirmed', async () => {
  const name = Effect.runSync(
    serviceAgentVersionChainNameUtils.makeName({
      ...ownerKey,
      agentName: agent.agentName,
      agentVersion: 1,
    }),
  );
  const history = env.SERVICE_AGENT_VERSION_CHAIN.getByName(name);
  const checkServiceAgentHistoryAlarm = vi
    .fn()
    .mockResolvedValueOnce('pending')
    .mockResolvedValueOnce('retired');
  const replaced = { ...env, ZEROSPIN_SYSTEM_ID: ownerKey.systemId };
  Reflect.set(replaced, 'ZEROSPIN_HOSTED_REGISTRATION', {
    checkServiceAgentHistoryAlarm,
  });
  Reflect.set(replaced, 'ZEROSPIN_VERSION_METADATA', { id: 'replacement' });
  await runInDurableObject(history, async (_, state) => {
    await withEnv(
      { ...replaced, ZEROSPIN_SYSTEM_NAME: system.name },
      async () => {
        const { ServiceAgentVersionChain: HostedHistory } =
          makeServiceAgentWorker({
            agentRelease: serviceExpiryV2,
            serviceRelease: system.services['agent-reservations'].releases[1],
          });
        const alarmOnly = new HostedHistory(state, replaced);
        expect('getCheckpoint' in alarmOnly).toBe(false);
        const rearm = vi.spyOn(state.storage, 'setAlarm');
        await alarmOnly.alarm();
        await alarmOnly.alarm();
        expect(checkServiceAgentHistoryAlarm.mock.calls).toEqual([
          [name, 'replacement'],
          [name, 'replacement'],
        ]);
        expect(rearm).toHaveBeenCalledTimes(1);
      },
    );
  });
});

it('opens only the bound hosted Agent namespace and projection', async () => {
  const agent = { agentName: 'service-expiry', agentVersion: 1 };
  class ReservationsWorker extends AgentEnrollmentWorker {
    protected override get hostedRelease() {
      return {
        ...agent,
        serviceName: ownerKey.serviceName,
        serviceVersion: ownerKey.serviceVersion,
      };
    }
  }
  const worker = new ReservationsWorker(createExecutionContext(), env);
  const name = Effect.runSync(
    serviceAgentVersionRepoNameUtils.makeName({ ...ownerKey, ...agent }),
  );
  const repo = await worker.openHostedAgentRepo(
    'SERVICE_AGENT_VERSION_REPO',
    name,
  );
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  await worker.openServiceAgentProjection(ownerKey, agent);
  await expect(
    worker.openServiceAgentProjection(ownerKey, { ...agent, agentVersion: 2 }),
  ).rejects.toThrow('Hosted Agent address mismatch');
  await expect(
    worker.openHostedAgentRepo(
      'SERVICE_AGENT_VERSION_REPO',
      name.replace('service-expiry', 'other'),
    ),
  ).rejects.toThrow('Hosted Agent address mismatch');
});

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

function projection() {
  return env.SERVICE_AGENT_VERSION_REPO.getByName(
    Effect.runSync(serviceAgentVersionRepoNameUtils.makeName(agentKey())),
  );
}

async function waitForOwnerPublication(destinationIndex: number) {
  const chain = await Effect.runPromise(
    getServiceVersionChain({ key: ownerKey }),
  );
  await expect
    .poll(
      async () =>
        (await chain.getEvaluatedCommandPage({ afterIndex: 0, maxIndex: 0 }))
          .result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: { lastIndex: destinationIndex },
    });
}

async function publishAgentChanges() {
  const repo = projection();
  const owner = await Effect.runPromise(
    getServiceVersionChain({ key: ownerKey }),
  );
  const { result } = await owner.getEvaluatedCommandPage({
    afterIndex: 0,
    maxIndex: 0,
  });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
  await owner.onAlarm();
  await expect
    .poll(
      async () =>
        (await runInDurableObject(repo, instance => instance.getNodeSnapshot()))
          .result,
      { timeout: 3_000 },
    )
    .toMatchObject({
      _tag: 'Success',
      success: { serviceIndex: result.success.lastIndex },
    });
  return result.success.lastIndex;
}

async function acknowledgedIndex() {
  const { result }: IRpcEnvelope<IRepoTableData> =
    await agentHistory().getRepoTableRows({
      tableName: 'nodeDeliveryAcknowledgement',
    });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
  return result.success.rows[0]?.acknowledgedIndex;
}

async function deliverAgentChanges() {
  const through = await publishAgentChanges();
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(through);
}

async function initialize() {
  const result = await node().initialize();
  if (result.result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.result.failure));
  }
  if (result.result.success === null) await deliverAgentChanges();
  await node().onAlarm();
  return result;
}
async function state() {
  return runInDurableObject(node(), ({ db, schema }) => ({
    wakes: db
      .select()
      .from(schema.pendingAgentWakes)
      .all()
      .sort((a, b) => a.resourceId.localeCompare(b.resourceId)),
    pending: db.select().from(schema.commandDeliveryOutbox).all(),
    predictions: db.select().from(schema.pendingAgentCommands).all(),
    head: db.select().from(schema.materializationHead).get(),
    initialization: db.select().from(schema.initializationState).get(),
    modelRows:
      db.all(
        sql`SELECT name FROM sqlite_master WHERE name = '__agent_view_agentReservation'`,
      ).length === 0
        ? []
        : db.all<{ id: string }>(
            sql`SELECT id FROM __agent_view_agentReservation ORDER BY id`,
          ),
    indexes: db.all<{ name: string }>(
      sql`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = '__agent_view_agentReservation'`,
    ),
    producer:
      db.select().from(schema.producerPosition).get()?.lastPushIndex ?? 0,
  }));
}
async function invoke(
  commandName: string,
  payload: Record<string, string | number>,
) {
  const index = ++position;
  const admitted = await source().admitFromServiceChain({
    source: {
      systemId: getInstanceSystemId(),
      serviceName: 'agent-reservations',
    },
    position: { sourceIndex: index, operationIndex: 0 },
    command: {
      commandName,
      contractVersion: 1,
      payload: JSON.stringify(payload),
      serviceName: 'agent-reservations',
      serviceVersion: 1,
      kind: 'system',
    },
  });
  expect(admitted.result).toMatchObject({ _tag: 'Success' });
  if (admitted.result._tag === 'Failure') throw new Error('Admission failed');
  expect(
    (await awaitOwnerCommandResult(admitted.result.success.destinationIndex))
      .result._tag,
  ).toBe('Success');
  await waitForOwnerPublication(admitted.result.success.destinationIndex);
}
async function change(id: string, expiresAt: number, action = 'create') {
  await invoke('changeServiceReservation', {
    reservationId: id,
    expiresAt,
    action,
  });
}
async function alarm() {
  return runInDurableObject(node(), instance =>
    instance.onAlarm().then(
      () => true,
      () => false,
    ),
  );
}

it('rearms a paused hosted wake on a warm Node, then checks the reservation and admits it only once', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await runInDurableObject(node(), async (instance, ctx) => {
    const before = await ctx.storage.getAlarm();
    const services = env as unknown as Record<string, unknown>;
    const previous = services.ZEROSPIN_HOSTED_REGISTRATION;
    const metadata = services.ZEROSPIN_VERSION_METADATA;
    try {
      services.ZEROSPIN_VERSION_METADATA = { id: 'v1' };
      services.ZEROSPIN_HOSTED_REGISTRATION = {
        registerRepo: async () => {
          throw new Error('agent-node-deployment-pending');
        },
      };
      await expect(instance.onAlarm()).rejects.toThrow();
      expect(await ctx.storage.getAlarm()).toBeGreaterThan(Number(before));
      expect(
        instance.db.select().from(instance.schema.pendingAgentWakes).all(),
      ).toHaveLength(1);
    } finally {
      if (previous === undefined) delete services.ZEROSPIN_HOSTED_REGISTRATION;
      else services.ZEROSPIN_HOSTED_REGISTRATION = previous;
      if (metadata === undefined) delete services.ZEROSPIN_VERSION_METADATA;
      else services.ZEROSPIN_VERSION_METADATA = metadata;
    }
  });
  expect((await rootInputRecords('admission')).objects).toHaveLength(0);
  expect(await alarm()).toBe(true);
  expect((await state()).wakes).toEqual([]);
  expect((await rootInputRecords('admission')).objects).toHaveLength(1);
});

it('wakes the last selected hosted Node after eviction solely to stop', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  const repo = node();
  await evictDurableObject(repo);
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const services = env as unknown as Record<string, unknown>;
  const previous = services.ZEROSPIN_HOSTED_REGISTRATION;
  const metadata = services.ZEROSPIN_VERSION_METADATA;
  const systemId = ownerKey.systemId;
  const priorSystemId = services.ZEROSPIN_SYSTEM_ID;
  try {
    services.ZEROSPIN_SYSTEM_ID = systemId;
    services.ZEROSPIN_VERSION_METADATA = { id: 'last' };
    services.ZEROSPIN_HOSTED_REGISTRATION = {
      getInstanceSystemId: async () => systemId,
      registerRepo: async () => ({
        result: { _tag: 'Success', success: 1 },
        telemetry: { spans: [], logs: [], links: [] },
      }),
    };
    await repo.onAlarm();
    const stopped = await state();
    expect(stopped.initialization).toMatchObject({
      agentVersion: 1,
      status: 'stopped',
    });
    expect(stopped.wakes).toEqual([]);
    expect(stopped.pending).toEqual([]);
    expect((await rootInputRecords('admission')).objects).toHaveLength(0);
  } finally {
    if (priorSystemId === undefined) delete services.ZEROSPIN_SYSTEM_ID;
    else services.ZEROSPIN_SYSTEM_ID = priorSystemId;
    if (previous === undefined) delete services.ZEROSPIN_HOSTED_REGISTRATION;
    else services.ZEROSPIN_HOSTED_REGISTRATION = previous;
    if (metadata === undefined) delete services.ZEROSPIN_VERSION_METADATA;
    else services.ZEROSPIN_VERSION_METADATA = metadata;
  }
});

it('applies structured selection changes to the Agent view and wake schedule', async () => {
  const publication = vi.spyOn(
    ServiceAgentVersionChain.prototype,
    'appendExposedCommands',
  );
  await change('arv_1', 0);
  await initialize();
  expect((await state()).wakes).toEqual([]);
  await change('arv_1', now + 1000, 'update');
  await initialize();
  expect((await state()).wakes.map(wake => wake.resourceId)).toEqual(['arv_1']);
  await change('arv_1', 0, 'update');
  await initialize();
  expect((await state()).wakes).toEqual([]);
  const published = publication.mock.calls.flatMap(([page]) => page.commands);
  expect(published.find(command => command.serviceIndex === 1)).toBeUndefined();
  expect(
    published.find(command => command.serviceIndex === 2)?.delta,
  ).toMatchObject({
    upserted: [{ id: 'arv_1', expiresAt: now + 1000 }],
    deleted: [],
  });
  expect(published.find(command => command.serviceIndex === 3)?.delta).toEqual({
    upserted: [],
    deleted: [{ modelName: 'agentReservation', id: 'arv_1' }],
  });
});

it('orders recorded, Node, Agent, direct and external admissions across both Service releases', async () => {
  const chain = source();
  const address = { serviceName: ownerKey.serviceName };
  const recorded = {
    source: { ...address, systemId: ownerKey.systemId },
    position: { sourceIndex: 1, operationIndex: 0 },
    command: {
      ...address,
      serviceVersion: 1,
      kind: 'system' as const,
      commandName: 'changeServiceReservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'arv_wake',
        expiresAt: now + 1_000,
        action: 'create',
      }),
    },
  };
  const first = (await chain.admitFromServiceChain(recorded)).result;
  if (first._tag === 'Failure') throw new Error(first.failure.message);
  expect(first.success.destinationIndex).toBe(1);
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await initialize();

  const binding = {
    serviceVersion: 2,
    sessionName: 'operator',
    nodeId: 'node_ordering',
    actorName: 'operator',
    actorVersion: 1,
    claims: { userId: 'one', department: 'billing' },
  };
  expect(
    (await chain.registerNode({ ...binding, create: true })).result,
  ).toEqual({ _tag: 'Success', success: true });
  const original = {
    ...address,
    ...binding,
    kind: 'actor' as const,
    commandName: 'createReservation',
    contractVersion: 1,
    payload: JSON.stringify({ reservationId: 'rsv_tab', expiresAt: 60_000 }),
    pushIndex: 1,
  };
  const fromNode = (await chain.admitFromServiceNode({ commands: [original] }))
    .result;
  if (fromNode._tag === 'Failure') throw new Error(fromNode.failure.message);

  vi.mocked(Date.now).mockReturnValue(now + 1_000);
  expect(await alarm()).toBe(true);
  await expect
    .poll(
      async () => (await chain.getServiceCommand({ serviceIndex: 3 })).result,
    )
    .toMatchObject({ success: { kind: 'agent' } });
  expect(
    (
      await chain.executeDirectSystemCommand({
        command: {
          ...address,
          serviceVersion: 2,
          kind: 'system',
          commandName: 'performReservationWork',
          contractVersion: 1,
          payload: JSON.stringify({
            reservationId: 'rsv_provider',
            expiresAt: 60_000,
            mode: 'success',
          }),
        },
      })
    ).result,
  ).toMatchObject({ success: { result: { _tag: 'Success' } } });
  expect((await chain.admitFromServiceChain(recorded)).result).toEqual(first);
  expect(
    (await chain.admitFromServiceNode({ commands: [original] })).result,
  ).toEqual(fromNode);

  const rows = [];
  for (const serviceIndex of [1, 2, 3, 4, 5]) {
    const { result } = await chain.getServiceCommand({ serviceIndex });
    if (result._tag === 'Failure' || result.success === null) {
      expect.fail('Missing admitted command at ' + serviceIndex);
    }
    rows.push(result.success);
  }
  expect(
    rows.map(row => [row.serviceVersion, row.kind, row.commandName]),
  ).toEqual([
    [1, 'system', 'changeServiceReservation'],
    [2, 'actor', 'createReservation'],
    [1, 'agent', 'expireServiceReservation'],
    [2, 'system', 'performReservationWork'],
    [2, 'system', 'recordReservationObservation'],
  ]);
  const ids = rows.map(row => row.id);
  for (const id of ids) {
    expect(id).toMatch(
      /^cmd_agent-reservations_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  }
  expect(ids).toEqual([...new Set(ids)].sort());
  expect(first.success.id).toBe(ids[0]);
  expect(fromNode.success).toEqual([{ _tag: 'Admitted', id: ids[1] }]);
  expect(rows[4]).toMatchObject({
    externalOrigin: { parentCommandId: ids[3], operationIndex: 1 },
  });
  expect((await chain.getServiceCommand({ serviceIndex: 6 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
}, 20_000);

it('restores the 10:00 wake after a 9:59 recovery alarm and admits the Service Agent command', async () => {
  const ten = Date.UTC(2030, 0, 1, 10);
  const nineFiftyNine = ten - 60_000;
  vi.mocked(Date.now).mockReturnValue(nineFiftyNine);
  await change('arv_1', ten + 60_000);
  expect((await initialize()).result).toMatchObject({ _tag: 'Success' });
  expect((await state()).wakes.map(wake => [wake.resourceId, wake.at])).toEqual(
    [['arv_1', ten + 60_000]],
  );
  await change('arv_1', ten, 'update');
  expect((await initialize()).result).toMatchObject({ _tag: 'Success' });
  expect((await state()).wakes.map(wake => [wake.resourceId, wake.at])).toEqual(
    [['arv_1', ten]],
  );
  await runInDurableObject(node(), async (repo, { storage }) => {
    await Effect.runPromise(repo.repoAlarms.commitWithRecovery(Effect.void));
    expect(await storage.getAlarm()).toBe(nineFiftyNine);
    await repo.onAlarm();
    expect(await storage.getAlarm()).toBe(ten);
  });
  vi.mocked(Date.now).mockReturnValue(ten);
  await runInDurableObject(node(), repo => repo.alarm());
  expect((await state()).wakes).toEqual([]);
  expect((await state()).producer).toBe(1);
  const admitted = await firstAdmission();
  expect(
    (await source().getServiceCommand({ serviceIndex: 3 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      id: expect.stringMatching(
        /^cmd_agent-reservations_[0-9a-f]{8}-[0-9a-f]{4}-7/,
      ),
      pushIndex: admitted.pushIndex,
    },
  });
  expect(admitted.command).not.toHaveProperty('id');
  expect(admitted.command).toMatchObject({
    kind: 'agent',
    agentName: 'service-expiry',
    agentVersion: 1,
    serviceVersion: 1,
    commandName: 'expireServiceReservation',
  });
  for (const { override, code } of [
    {
      override: { contractVersion: 2 },
      code: 'command-admission-grant-invalid',
    },
    {
      override: {
        commandName: 'changeServiceReservation',
        payload: JSON.stringify({
          reservationId: 'arv_1',
          expiresAt: now,
          action: 'update',
        }),
      },
      code: 'command-admission-grant-invalid',
    },
    {
      override: { payload: JSON.stringify({ reservationId: 5 }) },
      code: 'decode-command-payload-failed',
    },
  ]) {
    expect(
      (
        await source().admitFromServiceAgentNode({
          ...admitted,
          pushIndex: 2,
          command: {
            ...admitted.command,
            ...override,
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Failure', failure: { code } });
  }
  await waitForOwnerPublication(3);
  await deliverAgentChanges();
  expect(await alarm()).toBe(true);
  expect((await state()).producer).toBe(1);
}, 20000);

testWithSeparateAgentWorker(
  'completes Agent wake delivery through ServiceChain and the addressed owner release',
  async () => {
    // The split Worker has its own clock and cannot see the runner's mock.
    vi.restoreAllMocks();
    await change('arv_1', Date.now() - 1);
    expect(
      (await env.SYSTEM_REPO.getByName('system').initialize()).result,
    ).toMatchObject({ _tag: 'Success', success: [] });
    await expect
      .poll(
        async () =>
          (await source().getServiceCommand({ serviceIndex: 2 })).result,
        { timeout: 10000 },
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          kind: 'agent',
          agentName: 'service-expiry',
          agentVersion: 1,
          serviceVersion: 1,
          commandName: 'expireServiceReservation',
        },
      });
    expect((await awaitOwnerCommandResult(2)).result._tag).toBe('Success');
    expect(
      (await source().getServiceCommand({ serviceIndex: 3 })).result,
    ).toEqual({
      _tag: 'Success',
      success: null,
    });
  },
  20000,
);

it('keeps frozen delivery for invalid acknowledgements and acknowledges compacted positions without appending', async () => {
  const secondOwner = await Effect.runPromise(
    getServiceVersionRepo({ key: { ...ownerKey, serviceVersion: 2 } }),
  );
  expect((await secondOwner.awaitStartup()).result._tag).toBe('Success');
  await change('arv_1', now + 1000);
  await initialize();
  const publication = vi
    .spyOn(ServiceAgentVersionChain.prototype, 'appendExposedCommands')
    .mockRejectedValue(new Error('hold selection'));
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const fault = 'service-agent-test/admission-fault';
  const expected = { agentVersion: 1, acknowledgedPushIndex: 1 };
  for (const mode of ['wrong-version', 'short-checkpoint']) {
    await env.BUCKET.put(fault, mode);
    expect(await alarm()).toBe(false);
    const frozen = await state();
    expect(frozen.pending).toMatchObject([{ pushIndex: 1, agentVersion: 1 }]);
    expect(frozen.predictions).toMatchObject([{ pushIndex: 1 }]);
    expect(frozen.predictions[0]).not.toHaveProperty('id');
    expect(
      await (await env.BUCKET.get('service-agent-test/valid-reply'))?.json(),
    ).toEqual(expected);
  }
  const [submitted] = await readRootInputs<IAdmission>('admission');
  if (submitted === undefined) expect.fail('Missing original Agent submission');
  expect(submitted.command).not.toHaveProperty('id');
  await env.BUCKET.delete(fault);
  await alarm(); // Selected history is still held while the admission acknowledgement clears delivery.
  expect((await state()).pending).toEqual([]);
  expect((await state()).predictions).toMatchObject([{ pushIndex: 1 }]);
  publication.mockRestore();
  await deliverAgentChanges();
  expect((await state()).predictions).toEqual([]);
  const key = agentKey();
  const rows = await runInDurableObject(agentHistory(), ({ db }) =>
    readServiceAgentCommandPage({
      db,
      afterServiceIndex: 1,
      throughServiceIndex: 2,
    }),
  );
  expect(rows).toMatchObject([{ pushIndex: 1, serviceIndex: 2 }]);
  const receiver = await node().nodeFanoutSubscriber(key);
  try {
    expect((await receiver.receive({ rows, lastIndex: 2 })).result._tag).toBe(
      'Success',
    );
  } finally {
    receiver[Symbol.dispose]();
  }
  const tableRows = async (tableName: string) => {
    const { result }: IRpcEnvelope<IRepoTableData> =
      await source().getRepoTableRows({ tableName });
    if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
    return result.success.rows;
  };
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
  expect(
    (await source().admitFromServiceAgentNode({ ...submitted, pushIndex: 3 }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-agent-producer-index-mismatch' },
  });
  expect(await tableRows('admissionPosition')).toEqual(progress);
  expect(
    (await source().getServiceCommand({ serviceIndex: 3 })).result,
  ).toEqual({ _tag: 'Success', success: null });
  expect(
    (
      await source().activateAgentVersion({
        agentName: key.agentName,
        agentVersion: 2,
      })
    ).result._tag,
  ).toBe('Success');
  for (const pushIndex of [1, 2]) {
    expect(
      (await source().admitFromServiceAgentNode({ ...submitted, pushIndex }))
        .result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'agent-node-producer-version-conflict' },
    });
  }
}, 20000);

it('preserves the replacement prediction when its predecessor’s evaluated command is delivered twice', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  Reflect.set(agents, 'service-expiry', serviceExpiryV2);
  try {
    const systemRepo = env.AGENT_TEST_SYSTEM_REPO.getByName('system');
    expect(
      (await systemRepo.acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result._tag,
    ).toBe('Success');
    await evictDurableObject(node());
    expect(
      (await env.SYSTEM_REPO.getByName('system').initialize()).result._tag,
    ).toBe('Success');
    await deliverAgentChanges();
    await env.BUCKET.put('service-agent-test/admission-fault', 'before');
    vi.mocked(Date.now).mockReturnValue(now + 1000);
    expect(await alarm()).toBe(false);
    const frozen = await state();
    expect(frozen.pending).toMatchObject([{ agentVersion: 2, pushIndex: 1 }]);
    expect(frozen.predictions).toMatchObject([{ pushIndex: 1 }]);
    if (frozen.head === undefined) {
      expect.fail('Missing replacement materialization head');
    }
    const serviceIndex = frozen.head.serviceIndex + 1;
    const id = 'cmd_agent-reservations_01925cc0-0000-7000-8000-000000000001';
    const outcome = {
      result: { _tag: 'Success' as const, success: null },
      finalizedAt: new Date(now),
    };
    const dispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash: frozen.head.dispositionChainHash,
      serviceIndex,
      commandId: id,
      outcome,
    });
    // Replay a delayed predecessor evaluation at the replacement’s next selected position.
    const command = Schema.decodeUnknownSync(
      Schema.toType(EvaluatedServiceCommandSchema),
    )({
      ...ownerKey,
      id,
      commandName: 'expireServiceReservation',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'arv_1' }),
      kind: 'agent',
      agentName: 'service-expiry',
      agentVersion: 1,
      pushIndex: 1,
      serviceIndex,
      outcome,
      dispositionChainHash,
      operations: [],
    });
    const repo = projection();
    const replay = await repo.agentVersionRepoFanoutSubscriber(ownerKey);
    try {
      expect(
        (await replay.receive({ rows: [command], lastIndex: serviceIndex }))
          .result._tag,
      ).toBe('Success');
    } finally {
      replay[Symbol.dispose]();
    }
    await repo.onAlarm();
    const history = agentHistory();
    await expect
      .poll(async () => (await history.getCheckpoint()).result)
      .toMatchObject({ _tag: 'Success', success: { serviceIndex } });
    const rows = await runInDurableObject(history, ({ db }) =>
      readServiceAgentCommandPage({
        db,
        afterServiceIndex: serviceIndex - 1,
        throughServiceIndex: serviceIndex,
      }),
    );
    expect(rows).toMatchObject([{ id, serviceIndex }]);
    expect(rows[0]).not.toHaveProperty('pushIndex');
    const receiver = await node().nodeFanoutSubscriber(agentKey());
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(
          (await receiver.receive({ rows, lastIndex: serviceIndex })).result
            ._tag,
        ).toBe('Success');
      }
    } finally {
      receiver[Symbol.dispose]();
    }
    const applied = await state();
    expect(applied.head).toMatchObject({ serviceIndex, dispositionChainHash });
    expect(applied.predictions).toEqual(frozen.predictions);
    expect(applied.pending).toEqual(frozen.pending);
  } finally {
    Reflect.set(agents, 'service-expiry', agent);
  }
}, 20000);

it('bounds pending Agent publications and resumes the offered page after Chain recovery', async () => {
  const key = {
    systemId: getInstanceSystemId(),
    serviceName: 'agent-reservations',
    serviceVersion: 1,
    agentName: 'service-expiry',
    agentVersion: 1,
  };
  const repo = env.SERVICE_AGENT_VERSION_REPO.getByName(
    Effect.runSync(serviceAgentVersionRepoNameUtils.makeName(key)),
  );
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  expect((await repo.finishEnrollment()).result._tag).toBe('Success');
  const subscriber = await repo.agentVersionRepoFanoutSubscriber({
    systemId: key.systemId,
    serviceName: key.serviceName,
    serviceVersion: key.serviceVersion,
  });
  let previousDispositionChainHash = genesisDispositionChainHash();
  const rows = Array.from({ length: 65 }, (_, offset) => {
    const serviceIndex = offset + 1;
    const id = `cmd_pending_${serviceIndex}`;
    const outcome = {
      result: { _tag: 'Success' as const, success: null },
      finalizedAt: new Date(now),
    };
    const dispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash,
      serviceIndex,
      commandId: id,
      outcome,
    });
    previousDispositionChainHash = dispositionChainHash;
    return Schema.decodeUnknownSync(
      Schema.toType(EvaluatedServiceCommandSchema),
    )({
      id,
      serviceName: key.serviceName,
      serviceVersion: 1,
      serviceIndex,
      commandName: 'expireServiceReservation',
      contractVersion: 1,
      ...(offset < 4
        ? {
            kind: 'agent',
            agentName: offset === 1 ? 'other-expiry' : key.agentName,
            agentVersion: offset === 2 ? 2 : key.agentVersion,
            serviceVersion: offset === 3 ? 2 : key.serviceVersion,
            pushIndex: 1,
          }
        : { kind: 'system' }),
      payload: JSON.stringify({ reservationId: 'arv_1' }),
      outcome,
      dispositionChainHash,
      operations: [],
    });
  });
  const append = ServiceAgentVersionChain.prototype.appendExposedCommands;
  const publication = vi
    .spyOn(ServiceAgentVersionChain.prototype, 'appendExposedCommands')
    .mockImplementation(function (this: ServiceAgentVersionChain, input) {
      return append.call(this, {
        ...input,
        sourceKey: { ...input.sourceKey, serviceVersion: 2 },
      });
    });
  let subscribed = true;
  try {
    expect(
      (await subscriber.receive({ rows, lastIndex: 65 })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-projection-publication-batch-too-large' },
    });
    const sourceHistory = await Effect.runPromise(
      getServiceVersionChain({ key: ownerKey }),
    );
    const firstPage = { rows: rows.slice(0, 64), lastIndex: 64 };
    expect(
      (
        await sourceHistory.appendEvaluatedCommands({
          commands: firstPage.rows,
        })
      ).result._tag,
    ).toBe('Success');
    expect(
      (await subscriber.receive({ rows: rows.slice(0, 64), lastIndex: 65 }))
        .result._tag,
    ).toBe('Success');
    const finalPage = { rows: rows.slice(64), lastIndex: 65 };
    expect((await subscriber.receive(finalPage)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-projection-publication-backlog-full' },
    });
    expect(
      await runInDurableObject(repo, ({ db, schema }) => ({
        head: db.select().from(schema.materializationHead).get()?.serviceIndex,
        pending: db.select().from(schema.exposedCommandOutbox).all().length,
      })),
    ).toEqual({ head: 64, pending: 64 });
    expect((await subscriber.receive(firstPage)).result._tag).toBe('Success');
    subscriber[Symbol.dispose]();
    subscribed = false;
    await sourceHistory.onAlarm();
    expect(
      (
        await sourceHistory.appendEvaluatedCommands({
          commands: finalPage.rows,
        })
      ).result._tag,
    ).toBe('Success');
    await evictDurableObject(repo);
    publication.mockRestore();
    expect((await repo.awaitStartup()).result._tag).toBe('Success');
    await repo.onAlarm();
    await sourceHistory.onAlarm();
    await expect
      .poll(
        async () =>
          (
            await runInDurableObject(repo, instance =>
              instance.getNodeSnapshot(),
            )
          ).result,
      )
      .toMatchObject({
        _tag: 'Success',
        success: { serviceIndex: 65 },
      });
    expect(
      await runInDurableObject(repo, ({ db, schema }) =>
        db.select().from(schema.exposedCommandOutbox).all(),
      ),
    ).toEqual([]);
    const history = agentHistory();
    const [origin, ...otherInstallations] = await runInDurableObject(
      history,
      ({ db }) =>
        readServiceAgentCommandPage({
          db,
          afterServiceIndex: 0,
          throughServiceIndex: 4,
        }),
    );
    expect(origin).toMatchObject({ pushIndex: 1 });
    expect(otherInstallations).toHaveLength(3);
    for (const command of otherInstallations) {
      expect(command).not.toHaveProperty('pushIndex');
    }
    const retained = await runInDurableObject(history, ({ db, schema }) =>
      db
        .select({
          index: schema.exposedCommands.serviceIndex,
          id: schema.exposedCommands.id,
        })
        .from(schema.exposedCommands)
        .orderBy(schema.exposedCommands.serviceIndex)
        .all(),
    );
    expect(retained).toEqual(
      rows.map(row => ({ index: row.serviceIndex, id: row.id })),
    );
  } finally {
    publication.mockRestore();
    if (subscribed) subscriber[Symbol.dispose]();
  }
}, 20000);

// 1. Install an overdue snapshot. 2. Deliver cancellation before the first alarm.
it('cancels an overdue snapshot wake when the deletion arrives before the alarm', async () => {
  const callback = vi.spyOn(
    agent.wakeRules.reservationExpiry!.onWake,
    'program',
  );
  // 1. Leave the overdue occurrence pending.
  await change('arv_1', now - 1);
  expect((await node().initialize()).result).toMatchObject({
    _tag: 'Success',
    success: null,
  });
  expect((await state()).wakes).toMatchObject([{ at: now - 1 }]);
  // 2. The committed deletion prevents the callback.
  await change('arv_1', now - 1, 'delete');
  await deliverAgentChanges();
  expect(await alarm()).toBe(true);
  expect(callback).not.toHaveBeenCalled();
  expect(await state()).toMatchObject({
    head: { serviceIndex: 2 },
    wakes: [],
    producer: 0,
  });
}, 20000);

// 1. Publish cancellation. 2. Run expiry before delivery. 3. Check the refusal.
it('attempts expiry when the alarm wins before a published cancellation reaches the Node', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  const callback = vi.spyOn(
    agent.wakeRules.reservationExpiry!.onWake,
    'program',
  );
  // 1. Both Chains reach position 2 while the Node stays at 1.
  await change('arv_1', now + 1000, 'delete');
  await publishAgentChanges();
  expect((await agentHistory().getCheckpoint()).result).toMatchObject({
    _tag: 'Success',
    success: { serviceIndex: 2 },
  });
  expect((await state()).head?.serviceIndex).toBe(1);
  // 2. The alarm consumes one occurrence and submits one command.
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(true);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(await state()).toMatchObject({
    wakes: [],
    producer: 1,
    pending: [],
    predictions: [{ pushIndex: 1 }],
  });
  expect((await rootInputRecords('admission')).objects).toHaveLength(1);
  // 3. The owner sees the earlier cancellation.
  expect((await awaitOwnerCommandResult(3)).result).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'expireServiceReservation',
      pushIndex: 1,
      outcome: {
        result: {
          _tag: 'Failure',
          failure: { code: 'reservation-not-selected' },
        },
      },
      operations: [],
    },
  });
  await waitForOwnerPublication(3);
  await deliverAgentChanges();
  expect(await state()).toMatchObject({
    head: { serviceIndex: 3 },
    modelRows: [],
    predictions: [],
    producer: 1,
  });
}, 20000);

// 1. Break delivery. 2. Run a local wake. 3. Retry the complete suffix.
it.each(['empty page', 'skipped position'])(
  'retries a gap (%s) while a local expiry still runs',
  async fault => {
    await change('arv_1', now + 1000);
    await initialize();
    await change('arv_2', now + 5000);
    await change('arv_3', now + 6000);
    await publishAgentChanges();

    // 1. Leave the complete page on the Chain for redelivery.
    const open = ServiceAgentNodeRepo.prototype.nodeFanoutSubscriber;
    let failure: string | undefined;
    vi.spyOn(
      ServiceAgentNodeRepo.prototype,
      'nodeFanoutSubscriber',
    ).mockImplementationOnce(function (this: ServiceAgentNodeRepo, key) {
      const subscriber = open.call(this, key);
      const receive = subscriber.receive.bind(subscriber);
      const prototype: typeof subscriber = Object.getPrototypeOf(subscriber);
      vi.spyOn(prototype, 'receive').mockImplementationOnce(async page => {
        const rows = fault === 'empty page' ? [] : page.rows.slice(1);
        const reply = await receive({ ...page, rows });
        if (reply.result._tag === 'Failure') {
          failure = reply.result.failure.code;
        }
        return reply;
      });
      return subscriber;
    });
    await agentHistory().onAlarm();
    await expect.poll(() => failure).toBe('session-replay-gap');
    expect(await acknowledgedIndex()).toBe(1);
    expect((await state()).head?.serviceIndex).toBe(1);

    // 2. A gap leaves the existing deadline intact.
    vi.mocked(Date.now).mockReturnValue(now + 1000);
    expect(await alarm()).toBe(true);
    expect(await state()).toMatchObject({
      head: { serviceIndex: 1 },
      wakes: [],
      producer: 1,
      pending: [],
    });
    // 3. Retry from 1 with the newly evaluated command included.
    await waitForOwnerPublication(4);
    await deliverAgentChanges();
    expect(await state()).toMatchObject({
      head: { serviceIndex: 4 },
      predictions: [],
      wakes: [{ resourceId: 'arv_2' }, { resourceId: 'arv_3' }],
    });
  },
  20000,
);

it('keeps a consumed deadline consumed through other edits, and rearms when it changes', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(true);
  expect((await state()).producer).toBe(1);
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  await change('arv_2', now + 10000);
  await change('arv_1', now + 1000, 'update');
  await initialize();
  expect((await state()).wakes).toEqual([
    { ruleName: 'reservationExpiry', resourceId: 'arv_2', at: now + 10000 },
  ]);
  expect((await state()).producer).toBe(1);
  await change('arv_1', now + 5000, 'update');
  await initialize();
  expect((await state()).wakes.map(wake => [wake.resourceId, wake.at])).toEqual(
    [
      ['arv_1', now + 5000],
      ['arv_2', now + 10000],
    ],
  );
}, 20000);

it('discards partial stages, retries an unhandled wake, and commits handled recovery', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  const callback = agent.wakeRules.reservationExpiry!.onWake;
  const recovery = vi.spyOn(callback, 'onFailure');
  vi.spyOn(callback, 'program').mockImplementation(context =>
    Effect.gen(function* () {
      yield* context.stageCommand(agent.contracts.expireServiceReservation, {
        reservationId: 'arv_1',
      });
      // The owner also implements this command, but this Agent has no grant for it.
      yield* context.stageCommand(
        makeAgentCommandRef<typeof changeServiceReservationV1>(
          'changeServiceReservation',
          1,
        ),
        { reservationId: 'arv_1', expiresAt: now, action: 'update' },
      );
    }),
  );
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(false);
  expect((await state()).producer).toBe(0);
  expect((await state()).wakes).toHaveLength(1);
  const failure = recovery.mock.calls[0]?.[0].failure;
  expect(Cause.isCause(failure) && Cause.pretty(failure)).toContain(
    'agent-command-not-granted',
  );
  recovery.mockImplementation(context =>
    context
      .stageCommand(agent.contracts.expireServiceReservation, {
        reservationId: 'arv_1',
      })
      .pipe(Effect.asVoid),
  );
  expect(await alarm()).toBe(true);
  expect((await state()).producer).toBe(1);
  expect((await state()).wakes).toEqual([]);
}, 20000);

it('retains a wake and rolls back its command when consumption cannot commit', async () => {
  await initialize();
  expect((await state()).head?.serviceIndex).toBe(0);
  const deadline = now + 1000;
  const wakes = [{ resourceId: 'arv_1', at: deadline }];
  await change('arv_1', deadline);
  await deliverAgentChanges();
  expect(await state()).toMatchObject({
    head: { serviceIndex: 1 },
    wakes,
  });
  await runInDurableObject(node(), ({ db }) =>
    db.run(
      sql`CREATE TRIGGER prevent_wake_delete BEFORE DELETE ON pendingAgentWakes BEGIN SELECT RAISE(ABORT, 'commit failed'); END`,
    ),
  );
  try {
    vi.mocked(Date.now).mockReturnValue(deadline);
    expect(await alarm()).toBe(false);
    expect(await state()).toMatchObject({
      wakes,
      producer: 0,
      pending: [],
      predictions: [],
    });
  } finally {
    await runInDurableObject(node(), ({ db }) =>
      db.run(sql`DROP TRIGGER prevent_wake_delete`),
    );
  }
}, 20000);

it('persists initialization failure, pauses alarms, and retries through System initialization', async () => {
  selector.fail = true;
  await change('arv_1', now + 10000);
  expect((await initialize()).result).toMatchObject({ _tag: 'Success' });
  expect((await state()).initialization?.status).toBe('initializationFailed');
  selector.fail = false;
  expect(await alarm()).toBe(true);
  expect((await state()).initialization?.status).toBe('initializationFailed');
  expect(
    (await env.SYSTEM_REPO.getByName('system').initialize()).result,
  ).toMatchObject({ _tag: 'Success' });
  expect((await state()).initialization?.status).toBe('ready');
  expect((await state()).wakes.map(wake => wake.resourceId)).toEqual(['arv_1']);
}, 20000);

it('resumes a Service Agent with a frozen delivery and a future wake', async () => {
  await change('arv_1', now + 1000);
  await change('arv_2', now + 2000);
  await initialize();
  await env.BUCKET.put(admissionFault, 'before');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(false);
  const installed = await state();
  const offered = await firstAdmission();
  expect(installed.wakes).toMatchObject([{ resourceId: 'arv_2' }]);
  expect(installed.pending[0]).not.toHaveProperty('id');
  expect(installed.pending).toMatchObject([{ pushIndex: offered.pushIndex }]);

  await evictDurableObject(node());
  expect(await state()).toEqual(installed);
  await env.BUCKET.delete(admissionFault);
  await clearRootInputs('admission');
  await initialize();
  expect(await readRootInputs<IAdmission>('admission')).toEqual([offered]);
  expect((await state()).pending).toEqual([]);
}, 20000);

it('refuses an unsupported retained Agent layout before contacting the System catalog', async () => {
  await initialize();
  expect(
    (await readRootInputs<IRegistration>('registration')).some(
      ({ registration }) => registration.repoType === 'ServiceAgentNodeRepo',
    ),
  ).toBe(true);

  await evictDurableObject(node());
  await runInDurableObject(node(), async (installed, ctx) => {
    const { db } = installed;
    db.run(sql`ALTER TABLE producerPosition ADD COLUMN unknownCounter INTEGER`);
    await clearRootInputs('registration');
    let startup: Promise<unknown> | undefined;
    vi.spyOn(ctx, 'blockConcurrencyWhile').mockImplementation(callback => {
      const pending = callback();
      void pending.catch(() => {});
      startup = pending;
      return pending;
    });
    Reflect.construct(ServiceAgentNodeRepo, [ctx, env], installed.constructor);
    await expect(startup).rejects.toThrow(
      'Database table "producerPosition" differs from its declaration: column count differs',
    );
    expect(await readRootInputs<IRegistration>('registration')).toEqual([]);
    expect(
      db.all(
        sql`SELECT migrationId FROM applied_migrations ORDER BY migrationId`,
      ),
    ).toEqual([{ migrationId: 0 }]);
    expect(
      db.all(
        sql`SELECT name FROM sqlite_master WHERE name = 'pendingAgentCommands'`,
      ),
    ).toEqual([{ name: 'pendingAgentCommands' }]);
  });
}, 20000);

it('resumes the frozen delivery after redeploy without rearming its consumed wake', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  await env.BUCKET.put(admissionFault, 'after');
  const publication = vi
    .spyOn(ServiceAgentVersionChain.prototype, 'appendExposedCommands')
    .mockRejectedValue(new Error('pause selected history'));
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(false);
  const frozen = await state();
  const offered = await firstAdmission();
  expect(frozen.wakes).toEqual([]);
  expect(frozen.pending).toMatchObject([
    {
      pushIndex: 1,
      agentVersion: frozen.initialization!.agentVersion,
    },
  ]);

  expect(frozen.predictions).toMatchObject([{ pushIndex: offered.pushIndex }]);
  await evictDurableObject(node());
  expect(await state()).toEqual(frozen);
  publication.mockRestore();

  // Publication can arrive after the Chain committed admission but before the Node heard its reply.
  expect((await awaitOwnerCommandResult(2)).result._tag).toBe('Success');
  await waitForOwnerPublication(2);
  await deliverAgentChanges();
  expect(await alarm()).toBe(false);
  const published = await state();
  expect(published.head?.serviceIndex).toBe(2);
  expect(published.predictions).toEqual([]);
  expect(published.pending).toEqual(frozen.pending);
  await env.BUCKET.delete(admissionFault);
  await clearRootInputs('admission');
  await initialize();
  expect(await readRootInputs<IAdmission>('admission')).toEqual([offered]);
  const resumed = await state();
  expect(resumed.initialization).toEqual(frozen.initialization);
  expect(resumed.producer).toBe(1);
  expect(resumed.wakes).toEqual([]);
  expect(resumed.pending).toEqual([]);
  expect(
    (await source().getServiceCommand({ serviceIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      id: expect.stringMatching(
        /^cmd_agent-reservations_[0-9a-f]{8}-[0-9a-f]{4}-7/,
      ),
      pushIndex: offered.pushIndex,
    },
  });
  expect(
    (await source().getServiceCommand({ serviceIndex: 3 })).result,
  ).toEqual({ _tag: 'Success', success: null });
}, 20000);

it('preserves a pending wake on reopening the same declared release', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  const installed = await state();
  expect(installed.wakes).toHaveLength(1);

  selector.disabled = true;
  await evictDurableObject(node());
  await initialize();
  const resumed = await state();
  expect(resumed.initialization).toEqual(installed.initialization);
  expect(resumed.wakes).toEqual(installed.wakes);
}, 20000);

it.each(['replace', 'remove'] as const)(
  '%s abandons the old installation and fences delayed admissions',
  async transition => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    const deployedCatalog = env.AGENT_TEST_SYSTEM_REPO.getByName('system');
    const register = async () => {
      expect(
        (
          await deployedCatalog.acceptFixtureSystemSpec(
            makeSystemSpec({ system }),
          )
        ).result._tag,
      ).toBe('Success');
    };
    const reconcile = async () => {
      await evictDurableObject(node());
      const result = await systemRepo.initialize();
      expect(result.result).toMatchObject({
        _tag: 'Success',
        success: selector.fail
          ? [expect.stringContaining('service-expiry')]
          : [],
      });
      if (agents['service-expiry'] && !selector.fail) {
        expect((await state()).initialization?.status).toBe('ready');
        await node().onAlarm();
      }
    };
    await change('arv_1', now + 1000);
    await initialize();
    await env.BUCKET.put(
      admissionFault,
      transition === 'remove' ? 'after' : 'before',
    );
    vi.mocked(Date.now).mockReturnValue(now + 1000);
    expect(await alarm()).toBe(false);
    const old = await firstAdmission();
    expect((await state()).pending).toHaveLength(1);
    // A future deadline lets us observe installation separately from new delivery.
    await change('arv_1', now + 10000, 'update');
    await clearRootInputs('admission');
    try {
      if (transition === 'remove') {
        Reflect.deleteProperty(agents, 'service-expiry');
      } else {
        Reflect.set(agents, 'service-expiry', serviceExpiryV2);
      }
      const binding =
        transition === 'remove'
          ? null
          : {
              serviceVersion: serviceExpiryV2.serviceVersion,
              agentVersion: 2,
            };
      expect((await node().initialize(false, binding)).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'agent-node-deployment-pending' },
      });
      await register();
      // The old push is covered after removal registration, fresh after replacement
      // registration. Both are admissible until this Chain commits its local transition.
      await env.BUCKET.delete(admissionFault);
      expect(
        (await source().admitFromServiceAgentNode(old)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { agentVersion: 1, acknowledgedPushIndex: 1 },
      });
      await clearRootInputs('admission');
      selector.fail = transition === 'replace';
      await reconcile();
      if (transition === 'remove') {
        expect(
          (await source().admitFromServiceAgentNode(old)).result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'agent-node-producer-version-conflict' },
        });
        expect((await node().initialize(false, null, 1)).result._tag).toBe(
          'Success',
        );
        await clearRootInputs('admission');
      }
      expect((await state()).pending).toEqual([]);
      expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
      if (transition === 'remove') {
        expect((await state()).initialization?.status).toBe('stopped');
        expect((await state()).wakes).toEqual([]);
        await evictDurableObject(node());
        expect(await alarm()).toBe(true);
        expect(
          await runInDurableObject(node(), (_, ctx) => ctx.storage.getAlarm()),
        ).toBeNull();
        expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
        Reflect.set(agents, 'service-expiry', serviceExpiryV2);
        await register();
        await reconcile();
      } else {
        const failed = (await state()).initialization;
        expect(failed?.status).toBe('initializationFailed');
        selector.fail = false;
        await evictDurableObject(node());
        expect(await alarm()).toBe(true);
        expect((await state()).initialization).toEqual(failed);
        await reconcile();
        expect((await state()).initialization?.agentVersion).toBe(
          failed?.agentVersion,
        );
      }
      expect((await state()).modelRows).toEqual([{ id: 'arv_1' }]);
      expect((await state()).wakes.map(wake => wake.at)).toEqual([now + 10000]);
      expect(
        (await state()).indexes.some(
          index =>
            index.name ===
            '__agent_view_agentReservation_agent_reservation_expiry',
        ),
      ).toBe(true);
      for (const pushIndex of [1, 2]) {
        expect(
          (await source().admitFromServiceAgentNode({ ...old, pushIndex }))
            .result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'agent-node-producer-version-conflict' },
        });
      }
      const second = await source().getServiceCommand({ serviceIndex: 2 });
      expect(second.result).toMatchObject({
        _tag: 'Success',
        success: {
          kind: transition === 'remove' ? 'agent' : 'system',
        },
      });
      await clearRootInputs('admission');
      vi.mocked(Date.now).mockReturnValue(now + 10000);
      expect(await alarm()).toBe(true);
      const fresh = await firstAdmission();
      expect(fresh).toMatchObject({ pushIndex: 1 });
      expect(fresh.command.agentVersion).toBe(2);
      const stale = { agentName: 'service-expiry', agentVersion: 1 };
      expect((await source().activateAgentVersion(stale)).result._tag).toBe(
        'Failure',
      );
      expect((await source().retireAgentVersion(stale)).result._tag).toBe(
        'Success',
      );
      expect(
        (await source().activateAgentVersion({ ...stale, agentVersion: 2 }))
          .result._tag,
      ).toBe('Success');
      expect(
        (await source().admitFromServiceAgentNode(fresh)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { agentVersion: 2, acknowledgedPushIndex: 1 },
      });
      expect((await state()).pending).toEqual([]);
    } finally {
      Reflect.set(agents, 'service-expiry', agent);
    }
  },
  20000,
);

it.each(['activate', 'remove'] as const)(
  'preserves the exact accepted grant until the Chain can %s the replacement',
  async action => {
    const catalog = env.SYSTEM_REPO.getByName('system');
    const fixture = env.AGENT_TEST_SYSTEM_REPO.getByName('system');
    const accept = async () =>
      expect(
        (await fixture.acceptFixtureSystemSpec(makeSystemSpec({ system })))
          .result._tag,
      ).toBe('Success');
    const old: IAdmission = {
      source: {
        systemId: ownerKey.systemId,
        serviceName: ownerKey.serviceName,
        agentName: 'service-expiry',
      },
      pushIndex: 1,
      command: {
        kind: 'agent',
        agentName: 'service-expiry',
        agentVersion: 1,
        serviceName: ownerKey.serviceName,
        serviceVersion: 1,
        contractVersion: 1,
        commandName: 'expireServiceReservation',
        payload: JSON.stringify({ reservationId: 'arv_1' }),
      },
    };
    await initialize();
    Reflect.set(agents, 'service-expiry', serviceExpiryV2);
    try {
      await accept();
      await evictDurableObject(node());
      const hold = rootControl + 'hold-capture';
      const paused = rootControl + 'capture-paused';
      await env.BUCKET.put(hold, '');
      const capture = vi
        .spyOn(ServiceAgentVersionRepo.prototype, 'getNodeSnapshot')
        .mockImplementation(async () => {
          await env.BUCKET.put(paused, '');
          while (await env.BUCKET.head(hold)) {
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          throw new Error('snapshot interrupted');
        });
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
        await expect
          .poll(async () => !!(await env.BUCKET.head(paused)))
          .toBe(true);
        expect(completed).toBe(false);
        // V1's retained grant permits expiry only, even though the owner also exposes changes.
        expect(
          (
            await source().admitFromServiceAgentNode({
              ...old,
              command: {
                ...old.command,
                commandName: 'changeServiceReservation',
                payload: JSON.stringify({
                  reservationId: 'arv_1',
                  expiresAt: now,
                  action: 'update',
                }),
              },
            })
          ).result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'command-admission-grant-invalid' },
        });
        expect(
          (await source().admitFromServiceAgentNode(old)).result._tag,
        ).toBe('Success');
      } finally {
        await env.BUCKET.delete(hold);
      }
      expect(await installing).toBe(true);
      capture.mockRestore();
      const original = (await source().getServiceCommand({ serviceIndex: 1 }))
        .result;
      if (original._tag === 'Failure' || !original.success) {
        expect.fail('Missing admitted v1 command');
      }
      const originalId = original.success.id;
      if (action === 'remove') {
        Reflect.deleteProperty(agents, 'service-expiry');
        await accept();
        expect((await catalog.initialize()).result).toMatchObject({
          _tag: 'Success',
          success: [],
        });
        expect(
          (
            await source().activateAgentVersion({
              agentName: 'service-expiry',
              agentVersion: 2,
            })
          ).result._tag,
        ).toBe('Failure');
        expect(
          (await source().admitFromServiceAgentNode(old)).result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'agent-node-producer-version-conflict' },
        });
        return;
      }
      const fault = rootControl + 'lose-activation-reply';
      await env.BUCKET.put(fault, '');
      expect(await interrupted()).toBe(true);
      expect((await state()).initialization?.status).toBe('initializing');
      expect((await state()).wakes).toEqual([]);
      const first = {
        ...old,
        command: { ...old.command, agentVersion: 2 },
      };
      expect(
        (await source().admitFromServiceAgentNode(first)).result._tag,
      ).toBe('Success');
      for (const pushIndex of [1, 2]) {
        expect(
          (await source().admitFromServiceAgentNode({ ...old, pushIndex }))
            .result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'agent-node-producer-version-conflict' },
        });
      }
      await env.BUCKET.delete(fault);
      await evictDurableObject(node());
      const recapture = vi.spyOn(
        ServiceAgentVersionRepo.prototype,
        'getNodeSnapshot',
      );
      expect((await catalog.initialize()).result).toMatchObject({
        _tag: 'Success',
        success: [],
      });
      expect(recapture).not.toHaveBeenCalled();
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
        expect(
          (await source().getServiceCommand({ serviceIndex })).result,
        ).toMatchObject({
          _tag: 'Success',
          success: { serviceIndex, ...command },
        });
      }
      expect(
        (await source().getServiceCommand({ serviceIndex: 4 })).result,
      ).toMatchObject({ _tag: 'Success', success: null });
    } finally {
      Reflect.set(agents, 'service-expiry', agent);
    }
  },
  20000,
);
