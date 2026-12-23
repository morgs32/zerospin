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
import { serviceAgentNodeRepoMigratableDORepoConfig as nodeConfig } from '../../src/ServiceAgentNodeRepo/serviceAgentNodeRepoMigratableDORepoConfig.ts';
import { readServiceAgentCommandPage } from '../../src/ServiceAgentVersionChain/readServiceAgentHistory.ts';
import { ServiceAgentVersionChain } from '../../src/ServiceAgentVersionChain/ServiceAgentVersionChain.ts';
import { serviceAgentVersionChainNameUtils } from '../../src/ServiceAgentVersionChain/serviceAgentVersionChainName.ts';
import { ServiceAgentVersionRepo } from '../../src/ServiceAgentVersionRepo/ServiceAgentVersionRepo.ts';
import { serviceAgentVersionRepoNameUtils } from '../../src/ServiceAgentVersionRepo/serviceAgentVersionRepoName.ts';
import type { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { serviceChainNameUtils } from '../../src/ServiceChain/serviceChainName.ts';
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
const agentHistory = () =>
  env.SERVICE_AGENT_VERSION_CHAIN.getByName(
    Effect.runSync(serviceAgentVersionChainNameUtils.makeName(agentKey())),
  );
const now = Date.UTC(2030, 0, 1);
const reservation = {
  reservationId: 'arv_1',
  expiresAt: now + 1000,
  action: 'create',
};
const change = {
  ...address,
  serviceVersion: 1,
  kind: 'system',
  commandName: 'changeServiceReservation',
  contractVersion: 1,
} as const;
const createPayload = JSON.stringify(reservation);
const expiry = {
  ...address,
  serviceVersion: 1,
  kind: 'agent',
  agentName: 'service-expiry',
  agentVersion: 1,
  commandName: 'expireServiceReservation',
  contractVersion: 1,
  payload: JSON.stringify({ reservationId: 'arv_1' }),
} as const;
const success = { _tag: 'Success' };
const initialized = { _tag: 'Success', success: [] };
const staleProducer = {
  _tag: 'Failure',
  failure: { code: 'agent-node-producer-version-conflict' },
};
const systemRepo = () => env.SYSTEM_REPO.getByName('system');
const fixture = () => env.AGENT_TEST_SYSTEM_REPO.getByName('system');
const ownerHistory = () =>
  Effect.runPromise(getServiceVersionChain({ key: ownerKey }));

const node = () =>
  env.SERVICE_AGENT_NODE_REPO.getByName(
    Effect.runSync(
      nodeConfig.nameUtils.makeName({
        ...address,
        systemId: ownerKey.systemId,
        agentName: agent.agentName,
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
async function awaitOwnerCommandResult(serviceIndex: number) {
  const repo = await Effect.runPromise(
    getServiceVersionRepo({ key: ownerKey }),
  );
  return repo.awaitEvaluatedCommand({ serviceIndex });
}
beforeEach(async () => {
  await reset();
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
  resetServiceExpirySelectorState();
  await reset();
});
it.each([
  ['Agent', { agentName: 'other' }, 'fanout-subscriber-owner-mismatch'],
  ['Agent version', { agentVersion: 2 }, 'fanout-subscriber-owner-mismatch'],
  ['negative cursor', { currentIndex: -1 }, 'fanout-subscriber-index-invalid'],
  [
    'fractional cursor',
    { currentIndex: 0.5 },
    'fanout-subscriber-index-invalid',
  ],
  ['beyond tip', { currentIndex: 1 }, 'fanout-subscriber-index-invalid'],
] as const)(
  'rejects Agent subscription with invalid %s without recording a cursor',
  async (_, override, code) => {
    await runInDurableObject(agentHistory(), async (chain, { storage }) => {
      const { result } = await chain.nodeFanout.subscribe({
        ...agentKey(),
        currentIndex: 0,
        ...override,
      });
      expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
      expect(await storage.getAlarm()).toBeNull();
    });
    expect(await acknowledgedIndex()).toBeUndefined();
  },
);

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
    serviceAgentVersionChainNameUtils.makeName(agentKey()),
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
it('opens the bound hosted Agent namespace and projection', async () => {
  const worker = new ReservationsWorker(createExecutionContext(), env);
  const name = Effect.runSync(
    serviceAgentVersionRepoNameUtils.makeName(agentKey()),
  );
  const repo = await worker.openHostedAgentRepo(
    'SERVICE_AGENT_VERSION_REPO',
    name,
  );
  expect((await repo.awaitStartup()).result).toMatchObject(success);
  using projection = await worker.openServiceAgentProjection(ownerKey, {
    agentName: 'service-expiry',
    agentVersion: 1,
  });
  expect(projection.receive).toBeTypeOf('function');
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
    const lookup = vi.spyOn(env.SERVICE_AGENT_VERSION_REPO, 'getByName');
    const name = Effect.runSync(serviceAgentVersionRepoNameUtils.makeName(key));
    await expect(
      worker.openHostedAgentRepo('SERVICE_AGENT_VERSION_REPO', name),
    ).rejects.toThrow('Hosted Agent address mismatch');
    const { agentName, agentVersion, ...owner } = key;
    await expect(
      worker.openServiceAgentProjection(owner, { agentName, agentVersion }),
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

function projection() {
  return env.SERVICE_AGENT_VERSION_REPO.getByName(
    Effect.runSync(serviceAgentVersionRepoNameUtils.makeName(agentKey())),
  );
}

async function ownerTip() {
  const chain = await ownerHistory();
  const { result } = await chain.getEvaluatedCommandPage({
    afterIndex: 0,
    maxIndex: 0,
  });
  return result._tag === 'Success' ? result.success.lastIndex : result.failure;
}

const readSnapshot = (repo = projection()) =>
  runInDurableObject(repo, instance => instance.getNodeSnapshot());
async function projectionIndex() {
  const { result } = await readSnapshot();
  return result._tag === 'Success'
    ? result.success.serviceIndex
    : result.failure;
}

const acknowledgedIndex = () =>
  runInDurableObject(
    agentHistory(),
    ({ db, schema }) =>
      db.select().from(schema.nodeDeliveryAcknowledgement).get()
        ?.acknowledgedIndex,
  );
const selectedPage = (afterServiceIndex: number, throughServiceIndex: number) =>
  runInDurableObject(agentHistory(), ({ db }) =>
    readServiceAgentCommandPage({ db, afterServiceIndex, throughServiceIndex }),
  );

async function initialize(index: number) {
  await vi.waitUntil(async () => (await ownerTip()) === index);
  const { result } = await node().initialize();
  if (result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.failure));
  }
  if (result.success === null) {
    await (await ownerHistory()).onAlarm();
    await vi.waitUntil(async () => (await projectionIndex()) === index, {
      timeout: 3000,
    });
    await agentHistory().onAlarm();
    await vi.waitUntil(async () => (await acknowledgedIndex()) === index);
  }
  await node().onAlarm();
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

it('rearms a paused hosted wake on a warm Node, then checks the reservation and admits it only once', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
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
  await node().onAlarm();
  expect((await state()).wakes).toEqual([]);
  expect((await rootInputRecords('admission')).objects).toHaveLength(1);
});

it('wakes the last selected hosted Node after eviction solely to stop', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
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
  for (const [index, expiresAt] of [0, now + 1000, 0].entries()) {
    const payload = JSON.stringify({
      ...reservation,
      expiresAt,
      action: index === 0 ? 'create' : 'update',
    });
    await source().executeDirectSystemCommand({
      command: { ...change, payload },
    });
    await initialize(index + 1);
    expect((await state()).wakes.map(wake => wake.resourceId)).toEqual(
      expiresAt ? ['arv_1'] : [],
    );
  }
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
    command: { ...change, payload: createPayload },
  };
  const first = (await chain.admitFromServiceChain(recorded)).result;
  if (first._tag === 'Failure') throw new Error(first.failure.message);
  expect(first.success.destinationIndex).toBe(1);
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await initialize(1);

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
  await node().onAlarm();
  await expect.poll(() => commandAt(3)).toMatchObject({ kind: 'agent' });
  const direct = await chain.executeDirectSystemCommand({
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
  expect(direct.result).toMatchObject({ success: { result: success } });
  expect((await chain.admitFromServiceChain(recorded)).result).toEqual(first);
  expect(
    (await chain.admitFromServiceNode({ commands: [original] })).result,
  ).toEqual(fromNode);

  const rows = await Promise.all([1, 2, 3, 4, 5].map(commandAt));

  expect(
    rows.map(row => [row?.serviceVersion, row?.kind, row?.commandName]),
  ).toEqual([
    [1, 'system', 'changeServiceReservation'],
    [2, 'actor', 'createReservation'],
    [1, 'agent', 'expireServiceReservation'],
    [2, 'system', 'performReservationWork'],
    [2, 'system', 'recordReservationObservation'],
  ]);
  const ids = rows.map(row => row?.id);
  for (const id of ids) expect(id).toMatch(commandId);
  expect(ids).toEqual([...new Set(ids)].sort());
  expect(first.success.id).toBe(ids[0]);
  expect(fromNode.success).toEqual([{ _tag: 'Admitted', id: ids[1] }]);
  expect(rows[4]).toMatchObject({
    externalOrigin: { parentCommandId: ids[3], operationIndex: 1 },
  });
  expect(await commandAt(6)).toBeNull();
}, 20_000);

it('restores the 10:00 wake after a 9:59 recovery alarm and admits the Service Agent command', async () => {
  const ten = Date.UTC(2030, 0, 1, 10);
  const nineFiftyNine = ten - 60_000;
  vi.mocked(Date.now).mockReturnValue(nineFiftyNine);
  for (const [index, expiresAt] of [ten + 60_000, ten].entries()) {
    const action = index === 0 ? 'create' : 'update';
    const payload = JSON.stringify({ ...reservation, expiresAt, action });
    await source().executeDirectSystemCommand({
      command: { ...change, payload },
    });
    await initialize(index + 1);
    expect((await state()).wakes).toMatchObject([
      { resourceId: 'arv_1', at: expiresAt },
    ]);
  }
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
  expect(await commandAt(3)).toMatchObject({
    id: expect.stringMatching(commandId),
    pushIndex: admitted.pushIndex,
  });
  expect(admitted.command).not.toHaveProperty('id');
  expect(admitted.command).toEqual(expiry);
  await expect.poll(ownerTip).toBe(3);
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(3);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(3);
  await node().onAlarm();
  expect((await state()).producer).toBe(1);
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
    { payload: '{"reservationId":5}' },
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
  'completes Agent wake delivery through ServiceChain and the addressed owner release',
  async () => {
    // The split Worker has its own clock and cannot see the runner's mock.
    vi.restoreAllMocks();
    await source().executeDirectSystemCommand({
      command: {
        ...change,
        payload: JSON.stringify({ ...reservation, expiresAt: Date.now() - 1 }),
      },
    });
    await expect.poll(ownerTip).toBe(1);
    expect((await systemRepo().initialize()).result).toMatchObject({
      _tag: 'Success',
      success: [],
    });
    await expect
      .poll(() => commandAt(2), { timeout: 10_000 })
      .toMatchObject(expiry);
    expect((await awaitOwnerCommandResult(2)).result._tag).toBe('Success');
    expect(await commandAt(3)).toBeNull();
  },
  20000,
);

it('keeps frozen delivery for invalid acknowledgements and acknowledges compacted positions without appending', async () => {
  const secondOwner = await Effect.runPromise(
    getServiceVersionRepo({ key: { ...ownerKey, serviceVersion: 2 } }),
  );
  expect((await secondOwner.awaitStartup()).result._tag).toBe('Success');
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  const publication = vi
    .spyOn(ServiceAgentVersionChain.prototype, 'appendExposedCommands')
    .mockRejectedValue(new Error('hold selection'));
  vi.mocked(Date.now).mockReturnValue(now + 1000);

  const expected = { agentVersion: 1, acknowledgedPushIndex: 1 };
  for (const mode of ['wrong-version', 'short-checkpoint']) {
    await env.BUCKET.put(admissionFault, mode);
    await expect(Promise.resolve(node().onAlarm())).rejects.toThrow(
      'command-delivery-checkpoint-invalid',
    );
    const frozen = await state();
    expect(frozen.pending).toMatchObject([{ pushIndex: 1, agentVersion: 1 }]);
    expect(frozen.predictions).toMatchObject([{ pushIndex: 1 }]);
    expect(frozen.predictions[0]).not.toHaveProperty('id');
    expect(
      await (await env.BUCKET.get('service-agent-test/valid-reply'))?.json(),
    ).toEqual(expected);
  }
  const submitted = await firstAdmission();
  expect(submitted.command).not.toHaveProperty('id');
  await env.BUCKET.delete(admissionFault);
  await node().onAlarm(); // Selected history is still held while the admission acknowledgement clears delivery.
  expect((await state()).pending).toEqual([]);
  expect((await state()).predictions).toMatchObject([{ pushIndex: 1 }]);
  publication.mockRestore();
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(2);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(2);
  expect((await state()).predictions).toEqual([]);
  const key = agentKey();
  const rows = await selectedPage(1, 2);
  expect(rows).toMatchObject([{ pushIndex: 1, serviceIndex: 2 }]);
  {
    using receiver = await node().nodeFanoutSubscriber(key);
    expect(
      (await receiver.receive({ rows, lastIndex: 2 })).result,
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
}, 20000);

const sourceMismatch = expect.objectContaining({
  code: 'fanout-source-key-mismatch',
});
it.each(otherOwners)(
  'refuses a different %s at the projection',
  async (_, change) => {
    await runInDurableObject(projection(), repo => {
      expect(() =>
        repo.agentVersionRepoFanoutSubscriber({ ...ownerKey, ...change }),
      ).toThrow(sourceMismatch);
      expect(
        repo.db.select().from(repo.schema.exposedCommandOutbox).all(),
      ).toEqual([]);
    });
  },
);
it.each(otherAgents)(
  'refuses a different %s at Node delivery',
  async (_, change) => {
    await initialize(0);
    const before = await state();
    await runInDurableObject(node(), repo => {
      expect(() =>
        repo.nodeFanoutSubscriber({ ...agentKey(), ...change }),
      ).toThrow(sourceMismatch);
    });
    expect(await state()).toEqual(before);
  },
);

const outcome = {
  result: { _tag: 'Success' as const, success: null },
  finalizedAt: new Date(now),
};
const decodeEvaluated = Schema.decodeUnknownSync(
  Schema.toType(EvaluatedServiceCommandSchema),
);
it('preserves the replacement prediction when its predecessor’s evaluated command is delivered twice', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  Reflect.set(agents, 'service-expiry', serviceExpiryV2);
  const accepted = await fixture().acceptFixtureSystemSpec(
    makeSystemSpec({ system }),
  );
  expect(accepted.result).toMatchObject(success);
  await evictDurableObject(node());
  expect((await systemRepo().initialize()).result).toMatchObject(success);
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(1);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(1);
  await env.BUCKET.put(admissionFault, 'before');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
  const frozen = await state();
  expect(frozen.pending).toMatchObject([{ agentVersion: 2, pushIndex: 1 }]);
  expect(frozen.predictions).toMatchObject([{ pushIndex: 1 }]);
  if (frozen.head === undefined) {
    expect.fail('Missing replacement materialization head');
  }
  const serviceIndex = frozen.head.serviceIndex + 1;
  const id = 'cmd_agent-reservations_01925cc0-0000-7000-8000-000000000001';
  const dispositionChainHash = advanceDispositionChainHash({
    previousDispositionChainHash: frozen.head.dispositionChainHash,
    serviceIndex,
    commandId: id,
    outcome,
  });
  // A delayed V1 evaluation must not retire V2's prediction with the same pushIndex.
  const command = decodeEvaluated({
    ...expiry,
    id,
    pushIndex: 1,
    serviceIndex,
    outcome,
    dispositionChainHash,
    operations: [],
  });
  const repo = projection();
  using replay = await repo.agentVersionRepoFanoutSubscriber(ownerKey);
  const page = { rows: [command], lastIndex: serviceIndex };
  expect((await replay.receive(page)).result).toMatchObject(success);
  await repo.onAlarm();
  const history = agentHistory();
  await expect
    .poll(async () => (await history.getCheckpoint()).result)
    .toMatchObject({ _tag: 'Success', success: { serviceIndex } });
  const selected = {
    rows: await selectedPage(frozen.head.serviceIndex, serviceIndex),
    lastIndex: serviceIndex,
  };
  expect(selected.rows).toMatchObject([{ id, serviceIndex }]);
  expect(selected.rows[0]).not.toHaveProperty('pushIndex');
  using receiver = await node().nodeFanoutSubscriber(agentKey());
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await receiver.receive(selected)).result).toMatchObject(success);
    expect(await state()).toMatchObject({
      head: { serviceIndex, dispositionChainHash },
      predictions: frozen.predictions,
      pending: frozen.pending,
    });
  }
}, 20000);

it('bounds pending Agent publications and resumes the offered page after Chain recovery', async () => {
  const repo = projection();
  expect((await repo.awaitStartup()).result).toMatchObject(success);
  expect((await repo.finishEnrollment()).result).toMatchObject(success);
  const origins = [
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
    const origin = origins[offset];
    return decodeEvaluated({
      ...change,
      commandName: expiry.commandName,
      payload: expiry.payload,
      ...(origin && { ...origin, pushIndex: 1 }),
      id,
      serviceIndex,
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
  const sourceHistory = await ownerHistory();
  const firstPage = { rows: rows.slice(0, 64), lastIndex: 64 };
  const finalPage = { rows: rows.slice(64), lastIndex: 65 };
  const progress = () =>
    runInDurableObject(repo, ({ db, schema }) => ({
      head: db.select().from(schema.materializationHead).get()?.serviceIndex,
      pending: db.select().from(schema.exposedCommandOutbox).all().length,
    }));
  {
    using subscriber = await repo.agentVersionRepoFanoutSubscriber(ownerKey);
    const before = await progress();
    expect(
      (await subscriber.receive({ rows, lastIndex: 65 })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-projection-publication-batch-too-large' },
    });
    expect(await progress()).toEqual(before);
    const appended = await sourceHistory.appendEvaluatedCommands({
      commands: firstPage.rows,
    });
    expect(appended.result).toMatchObject(success);
    const offered = await subscriber.receive({ ...firstPage, lastIndex: 65 });
    expect(offered.result).toMatchObject(success);
    expect((await subscriber.receive(finalPage)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-projection-publication-backlog-full' },
    });
    expect(await progress()).toEqual({ head: 64, pending: 64 });
    expect((await subscriber.receive(firstPage)).result).toMatchObject(success);
  }
  await sourceHistory.onAlarm();
  const last = await sourceHistory.appendEvaluatedCommands({
    commands: finalPage.rows,
  });
  expect(last.result).toMatchObject(success);
  await evictDurableObject(repo);
  publication.mockRestore();
  expect((await repo.awaitStartup()).result).toMatchObject(success);
  await repo.onAlarm();
  await sourceHistory.onAlarm();
  await expect
    .poll(() => readSnapshot(repo))
    .toMatchObject({ result: { success: { serviceIndex: 65 } } });
  expect(await progress()).toEqual({ head: 65, pending: 0 });
  const retained = [
    ...(await selectedPage(0, 64)),
    ...(await selectedPage(64, 65)),
  ];
  expect(retained).toMatchObject(
    rows.map(({ id, serviceIndex }) => ({ id, serviceIndex })),
  );
  expect(retained[0]).toMatchObject({ pushIndex: 1 });
  for (const command of retained.slice(1)) {
    expect(command).not.toHaveProperty('pushIndex');
  }
}, 20000);

// 1. Install an overdue snapshot. 2. Deliver cancellation before the first alarm.
it('cancels an overdue snapshot wake when the deletion arrives before the alarm', async () => {
  const callback = vi.spyOn(
    agent.wakeRules.reservationExpiry!.onWake,
    'program',
  );
  // 1. Leave the overdue occurrence pending.
  await source().executeDirectSystemCommand({
    command: {
      ...change,
      payload: JSON.stringify({ ...reservation, expiresAt: now - 1 }),
    },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await node().initialize()).result).toMatchObject({
    _tag: 'Success',
    success: null,
  });
  expect((await state()).wakes).toMatchObject([{ at: now - 1 }]);
  // 2. The committed deletion prevents the callback.
  await source().executeDirectSystemCommand({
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
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(2);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(2);
  await node().onAlarm();
  expect(callback).not.toHaveBeenCalled();
  expect(await state()).toMatchObject({
    head: { serviceIndex: 2 },
    wakes: [],
    producer: 0,
  });
}, 20000);

// 1. Publish cancellation. 2. Run expiry before delivery. 3. Check the refusal.
it('attempts expiry when the alarm wins before a published cancellation reaches the Node', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  const callback = vi.spyOn(
    agent.wakeRules.reservationExpiry!.onWake,
    'program',
  );
  // 1. Both Chains reach position 2 while the Node stays at 1.
  await source().executeDirectSystemCommand({
    command: {
      ...change,
      payload: JSON.stringify({ ...reservation, action: 'delete' }),
    },
  });
  await expect.poll(ownerTip).toBe(2);
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(2);
  expect((await agentHistory().getCheckpoint()).result).toMatchObject({
    _tag: 'Success',
    success: { serviceIndex: 2 },
  });
  expect((await state()).head?.serviceIndex).toBe(1);
  // 2. The alarm consumes one occurrence and submits one command.
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await node().onAlarm();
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
  await expect.poll(ownerTip).toBe(3);
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(3);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(3);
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
    await source().executeDirectSystemCommand({
      command: { ...change, payload: createPayload },
    });
    await initialize(1);
    for (const [reservationId, expiresAt] of [
      ['arv_2', now + 5000],
      ['arv_3', now + 6000],
    ]) {
      const payload = JSON.stringify({
        ...reservation,
        reservationId,
        expiresAt,
      });
      await source().executeDirectSystemCommand({
        command: { ...change, payload },
      });
    }
    await expect.poll(ownerTip).toBe(3);
    await (await ownerHistory()).onAlarm();
    await expect.poll(projectionIndex, { timeout: 3000 }).toBe(3);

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
    await node().onAlarm();
    expect(await state()).toMatchObject({
      head: { serviceIndex: 1 },
      wakes: [],
      producer: 1,
      pending: [],
    });
    // 3. Retry from 1 with the newly evaluated command included.
    await expect.poll(ownerTip).toBe(4);
    await (await ownerHistory()).onAlarm();
    await expect.poll(projectionIndex, { timeout: 3000 }).toBe(4);
    await agentHistory().onAlarm();
    await expect.poll(acknowledgedIndex).toBe(4);
    expect(await state()).toMatchObject({
      head: { serviceIndex: 4 },
      predictions: [],
      wakes: [{ resourceId: 'arv_2' }, { resourceId: 'arv_3' }],
    });
  },
  20000,
);

it('keeps a consumed deadline consumed through other edits, and rearms when it changes', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await node().onAlarm();
  expect((await state()).producer).toBe(1);
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  for (const edit of [
    { reservationId: 'arv_2', expiresAt: now + 10000 },
    { action: 'update' },
  ]) {
    const payload = JSON.stringify({ ...reservation, ...edit });
    await source().executeDirectSystemCommand({
      command: { ...change, payload },
    });
  }
  await initialize(4);
  expect((await state()).wakes).toEqual([
    { ruleName: 'reservationExpiry', resourceId: 'arv_2', at: now + 10000 },
  ]);
  expect((await state()).producer).toBe(1);
  const payload = JSON.stringify({
    ...reservation,
    action: 'update',
    expiresAt: now + 5000,
  });
  await source().executeDirectSystemCommand({
    command: { ...change, payload },
  });
  await initialize(5);
  expect((await state()).wakes.map(wake => [wake.resourceId, wake.at])).toEqual(
    [
      ['arv_1', now + 5000],
      ['arv_2', now + 10000],
    ],
  );
}, 20000);

it('discards partial stages, retries an unhandled wake, and commits handled recovery', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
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
  await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
  expect(await state()).toMatchObject({
    producer: 0,
    wakes: [{ resourceId: 'arv_1' }],
    pending: [],
    predictions: [],
  });
  expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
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
  await node().onAlarm();
  expect((await state()).producer).toBe(1);
  expect((await state()).wakes).toEqual([]);
}, 20000);

it('retains a wake and rolls back its command when consumption cannot commit', async () => {
  await initialize(0);
  expect((await state()).head?.serviceIndex).toBe(0);
  const deadline = now + 1000;
  const wakes = [{ resourceId: 'arv_1', at: deadline }];
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(1);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(1);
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
    await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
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
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  expect((await state()).initialization?.status).toBe('initializationFailed');
  selector.fail = false;
  await node().onAlarm();
  expect((await state()).initialization?.status).toBe('initializationFailed');
  expect((await systemRepo().initialize()).result).toMatchObject(success);
  expect((await state()).initialization?.status).toBe('ready');
  expect((await state()).wakes.map(wake => wake.resourceId)).toEqual(['arv_1']);
}, 20000);

it('resumes a Service Agent with a frozen delivery and a future wake', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await source().executeDirectSystemCommand({
    command: {
      ...change,
      payload: JSON.stringify({
        ...reservation,
        reservationId: 'arv_2',
        expiresAt: now + 2000,
      }),
    },
  });
  await initialize(2);
  await env.BUCKET.put(admissionFault, 'before');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
  const installed = await state();
  const offered = await firstAdmission();
  expect(installed.wakes).toMatchObject([{ resourceId: 'arv_2' }]);
  expect(installed.pending[0]).not.toHaveProperty('id');
  expect(installed.pending).toMatchObject([{ pushIndex: offered.pushIndex }]);

  selector.disabled = true;
  await evictDurableObject(node());
  expect(await state()).toEqual(installed);
  await env.BUCKET.delete(admissionFault);
  await clearRootInputs('admission');
  expect((await node().initialize()).result).toMatchObject({
    _tag: 'Success',
    success: null,
  });
  expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
  await node().onAlarm();
  expect(await readRootInputs<IAdmission>('admission')).toEqual([offered]);
  expect(await state()).toMatchObject({
    initialization: installed.initialization,
    wakes: installed.wakes,
    pending: [],
  });
}, 20000);

it('refuses an unsupported retained Agent layout before contacting the System catalog', async () => {
  await initialize(0);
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
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  await env.BUCKET.put(admissionFault, 'after');
  const publication = vi
    .spyOn(ServiceAgentVersionChain.prototype, 'appendExposedCommands')
    .mockRejectedValue(new Error('pause selected history'));
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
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
  await expect.poll(ownerTip).toBe(2);
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(2);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(2);
  await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
  const published = await state();
  expect(published.head?.serviceIndex).toBe(2);
  expect(published.predictions).toEqual([]);
  expect(published.pending).toEqual(frozen.pending);
  await env.BUCKET.delete(admissionFault);
  await clearRootInputs('admission');
  expect((await node().initialize()).result).toMatchObject({
    _tag: 'Success',
    success: null,
  });
  expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
  await node().onAlarm();
  expect(await readRootInputs<IAdmission>('admission')).toEqual([offered]);
  const resumed = await state();
  expect(resumed.initialization).toEqual(frozen.initialization);
  expect(resumed.producer).toBe(1);
  expect(resumed.wakes).toEqual([]);
  expect(resumed.pending).toEqual([]);
  expect(await commandAt(2)).toMatchObject({
    id: expect.stringMatching(commandId),
    pushIndex: offered.pushIndex,
  });
  expect(await commandAt(3)).toBeNull();
}, 20000);

it.each([
  {
    transition: 'replace',
    fault: 'before',
    tip: 2,
    binding: { serviceVersion: 1, agentVersion: 2 },
    secondCommandKind: 'system',
  },
  {
    transition: 'remove',
    fault: 'after',
    tip: 3,
    binding: null,
    secondCommandKind: 'agent',
  },
] as const)(
  '$transition abandons the old installation and fences delayed admissions',
  async ({ fault, tip, binding, secondCommandKind }) => {
    const removed = binding === null;
    await source().executeDirectSystemCommand({
      command: { ...change, payload: createPayload },
    });
    await initialize(1);
    await env.BUCKET.put(admissionFault, fault);
    vi.mocked(Date.now).mockReturnValue(now + 1000);
    await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
    const old = await firstAdmission();
    expect((await state()).pending).toHaveLength(1);
    // A future deadline lets us observe installation separately from new delivery.
    await source().executeDirectSystemCommand({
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
    if (removed) Reflect.deleteProperty(agents, 'service-expiry');
    else Reflect.set(agents, 'service-expiry', serviceExpiryV2);

    expect((await node().initialize(false, binding)).result).toMatchObject({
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
    selector.fail = !removed;
    await evictDurableObject(node());
    const firstInstall = await systemRepo().initialize();
    expect(firstInstall.result).toEqual({
      _tag: 'Success',
      success: removed ? [] : [expect.stringContaining('service-expiry')],
    });
    if (removed) {
      expect(
        (await source().admitFromServiceAgentNode(old)).result,
      ).toMatchObject(staleProducer);
      expect((await node().initialize(false, null, 1)).result._tag).toBe(
        'Success',
      );
      await clearRootInputs('admission');
      expect(await state()).toMatchObject({
        pending: [],
        initialization: { status: 'stopped' },
        wakes: [],
      });
      await evictDurableObject(node());
      await node().onAlarm();
      expect(
        await runInDurableObject(node(), (_, ctx) => ctx.storage.getAlarm()),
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
      expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
      selector.fail = false;
      await evictDurableObject(node());
      await node().onAlarm();
      expect((await state()).initialization).toEqual(failed);
    }
    await evictDurableObject(node());
    expect((await systemRepo().initialize()).result).toEqual(initialized);
    expect((await state()).initialization).toMatchObject({
      status: 'ready',
      agentVersion: 2,
    });
    await node().onAlarm();
    expect(await state()).toMatchObject({
      modelRows: [{ id: 'arv_1' }],
      wakes: [{ at: now + 10000 }],
      indexes: expect.arrayContaining([
        { name: '__agent_view_agentReservation_agent_reservation_expiry' },
      ]),
    });
    for (const pushIndex of [1, 2]) {
      expect(
        (await source().admitFromServiceAgentNode({ ...old, pushIndex }))
          .result,
      ).toMatchObject(staleProducer);
    }
    expect((await commandAt(2))?.kind).toBe(secondCommandKind);
    await clearRootInputs('admission');
    vi.mocked(Date.now).mockReturnValue(now + 10000);
    await node().onAlarm();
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

it.each(['activate', 'remove'] as const)(
  'preserves the exact accepted grant until the Chain can %s the replacement',
  async action => {
    const catalog = systemRepo();

    const old: IAdmission = {
      source: {
        systemId: ownerKey.systemId,
        ...address,
        agentName: expiry.agentName,
      },
      pushIndex: 1,
      command: { ...expiry },
    };
    await initialize(0);
    Reflect.set(agents, 'service-expiry', serviceExpiryV2);
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
    await evictDurableObject(node());
    // The requesting test and the paused Durable Object have separate I/O contexts.
    const hold = rootControl + 'hold-snapshot';
    const paused = rootControl + 'snapshot-paused';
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
      await expect.poll(() => env.BUCKET.head(paused)).not.toBeNull();
      expect(completed).toBe(false);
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
      await env.BUCKET.delete(hold);
    }
    expect(await installing).toBe(true);
    capture.mockRestore();
    const originalId = (await commandAt(1))?.id;
    expect(originalId).toMatch(commandId);
    if (action === 'remove') {
      Reflect.deleteProperty(agents, 'service-expiry');
      expect(
        (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
          .result,
      ).toMatchObject(success);
      expect((await catalog.initialize()).result).toMatchObject(initialized);
      const activation = await source().activateAgentVersion({
        agentName: expiry.agentName,
        agentVersion: 2,
      });
      expect(activation.result).toMatchObject(staleProducer);
      expect(
        (await source().admitFromServiceAgentNode(old)).result,
      ).toMatchObject(staleProducer);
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
    expect((await source().admitFromServiceAgentNode(first)).result._tag).toBe(
      'Success',
    );
    for (const pushIndex of [1, 2]) {
      expect(
        (await source().admitFromServiceAgentNode({ ...old, pushIndex }))
          .result,
      ).toMatchObject(staleProducer);
    }
    await env.BUCKET.delete(fault);
    await evictDurableObject(node());
    const recapture = vi.spyOn(
      ServiceAgentVersionRepo.prototype,
      'getNodeSnapshot',
    );
    expect((await catalog.initialize()).result).toMatchObject(initialized);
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
      expect(await commandAt(serviceIndex)).toMatchObject({
        serviceIndex,
        ...command,
      });
    }
    expect(await commandAt(4)).toBeNull();
  },
  20000,
);
