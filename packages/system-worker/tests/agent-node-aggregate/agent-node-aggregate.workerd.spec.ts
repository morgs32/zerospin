import { AggregateAgentRepo } from '@zerospin/agent-worker/AgentRepos';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData, ISystemSpec } from '@zerospin/core/system/types';
import type { IRpcEnvelope } from '@zerospin/logger';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { aggregateActorVersionRepoNameUtils } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { aggregateAgentRepoMigratableDORepoConfig as repoConfig } from '../../src/AggregateAgentRepo/aggregateAgentRepoMigratableDORepoConfig.ts';
import type { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { aggregateChainNameUtils } from '../../src/AggregateChain/aggregateChainName.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { aggregateVersionChainNameUtils } from '../../src/AggregateVersionChain/aggregateVersionChainName.ts';
import { EvaluatedAggregateCommandSchema } from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getAggregateVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import type { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
import {
  agentInputFixture,
  observeAgentRecoveryErrors,
  readAgentInputPages,
  readMaterializationHead,
} from '../agentInputFixture.ts';
import { viewerV1 } from '../declarations/aggregateActors/viewerV1.ts';
import { readPendingAgentOccurrences } from '../readPendingAgentOccurrences.ts';

import {
  aggregateExpiryScheduleState,
  resetAggregateExpiryScheduleState,
} from './aggregateExpiryControls.ts';
import { aggregateExpiryV1 } from './aggregateExpiryV1.ts';
import { aggregateExpiryV2 } from './aggregateExpiryV2.ts';
import { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      BUCKET: R2Bucket;
      AGENT_TEST_SYSTEM_REPO: DurableObjectNamespace<
        Rpc.DurableObjectBranded & {
          getRecoveryAlarm(): Promise<number | null>;
          onAlarm(): Promise<void>;
          acceptFixtureSystemSpec(
            spec: ISystemSpec,
          ): ReturnType<SystemRepo['registerSystemSpec']>;
        }
      >;
      AGENT_TEST_AGGREGATE_HISTORY: Env['AGGREGATE_VERSION_CHAIN'];
      AGENT_TEST_AGGREGATE_HISTORY_V2: Env['AGGREGATE_VERSION_CHAIN'];
      AGENT_TEST_AGGREGATE_ACTOR_V2: Env['AGGREGATE_ACTOR_VERSION_REPO'];
    }
  }
}

type IAdmission = Parameters<AggregateChain['admitFromAggregateAgentNode']>[0];
type IRetirement = Parameters<AggregateChain['retireAgentVersion']>[0];

const chainControl = 'aggregate-agent-test/';
const address = { aggregateName: 'agent-account', aggregateId: 'acc_agent' };
const ownerKey = {
  systemId: getInstanceSystemId(),
  ...address,
  aggregateVersion: 1,
};
const agents = system.aggregates['agent-account'].agents;
const now = Date.UTC(2030, 0, 1);
const reservation = {
  reservationId: 'arv_1',
  expiresAt: now + 1000,
  action: 'create',
};
const change = {
  ...address,
  aggregateVersion: 1,
  origin: 'direct',
  commandName: 'changeAggregateReservation',
  contractVersion: 1,
} as const;
const createPayload = JSON.stringify(reservation);
const expiry = {
  ...address,
  aggregateVersion: 1,
  agentName: 'aggregate-expiry',
  agentVersion: 1,
  commandName: 'expireScheduledReservation',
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
  env.AGENT_TEST_AGGREGATE_HISTORY.getByName(
    Effect.runSync(aggregateVersionChainNameUtils.makeName(ownerKey)),
  );

const agentRepo = (
  aggregateId = ownerKey.aggregateId,
  agentName = 'aggregate-expiry',
) =>
  env.AGGREGATE_AGENT_REPO.getByName(
    Effect.runSync(
      repoConfig.nameUtils.makeName({
        ...address,
        systemId: ownerKey.systemId,
        aggregateId,
        agentName,
      }),
    ),
  );
const source = (aggregateId = ownerKey.aggregateId) =>
  env.AGGREGATE_CHAIN.getByName(
    Effect.runSync(
      aggregateChainNameUtils.makeName({
        ...address,
        systemId: ownerKey.systemId,
        aggregateId,
      }),
    ),
  );
const agentKey = (
  agentName = 'aggregate-expiry',
  agentVersion = agents['aggregate-expiry'].agentVersion,
) => ({ ...ownerKey, agentName, agentVersion });
beforeEach(async () => {
  await reset();
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const spec = makeSystemSpec({ system });
  const accepted = await fixture().acceptFixtureSystemSpec(spec);
  expect(accepted.result).toMatchObject(success);
});
afterEach(async () => {
  vi.restoreAllMocks();
  Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV1);
  Reflect.deleteProperty(agents, 'additional-expiry');
  resetAggregateExpiryScheduleState();
  await reset();
});
function chainInputRecords(kind: 'admission' | 'retirement') {
  return env.BUCKET.list({ prefix: chainControl + kind + '/' });
}

async function readChainInputs<Input>(kind: 'admission' | 'retirement') {
  const records = await chainInputRecords(kind);
  return Promise.all(
    records.objects.map(async ({ key }) => {
      const record = await env.BUCKET.get(key);
      if (record === null) throw new Error('Missing root Chain input ' + key);
      return record.json<Input>();
    }),
  );
}

async function aggregateChainRows(tableName: string) {
  const { result }: IRpcEnvelope<IRepoTableData> =
    await source().getRepoTableRows({ tableName });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
  return result.success.rows;
}

async function ownerTip() {
  const chain = ownerHistory();
  const { result } = await chain.getEvaluatedCommandPage({
    afterIndex: 0,
    maxIndex: 0,
  });
  return result._tag === 'Success' ? result.success.lastIndex : result.failure;
}

async function state(repo = agentRepo()) {
  return runInDurableObject(repo, ({ db, schema }) => ({
    occurrences: readPendingAgentOccurrences(db),
    pending: db.select().from(schema.commandDeliveryOutbox).all(),
    head: db.select().from(schema.materializationHead).get(),
    initialization: db.select().from(schema.initializationState).get(),
    producer:
      db.select().from(schema.producerPosition).get()?.lastPushIndex ?? 0,
  }));
}

const commandId =
  /^cmd_agent-account_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
async function commandAt(aggregateIndex: number) {
  const { result } = await source().getAggregateCommand({ aggregateIndex });
  if (result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.failure));
  }
  return result.success;
}
it('orders recorded, Node, Agent, direct and external admissions across both Aggregate releases', async () => {
  const chain = source();
  const recorded = {
    source: { ...address, systemId: ownerKey.systemId },
    position: { sourceIndex: 1, operationIndex: 0 },
    command: {
      ...address,
      aggregateVersion: 1,
      commandName: change.commandName,
      contractVersion: 1,
      payload: createPayload,
    },
  };
  const first = (await chain.admitFromAggregateChain(recorded)).result;
  if (first._tag === 'Failure') throw new Error(first.failure.message);
  if ('_tag' in first.success) expect.fail(first.success.diagnostic);
  expect(first.success.destinationIndex).toBe(1);
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);

  const binding = {
    aggregateVersion: 2,
    sessionName: 'viewer',
    nodeId: 'node_ordering',
    actorName: 'viewer',
    actorVersion: 1,
    claims: {
      identity: { userId: 'one' },
      claims: {},
      identityBindings: {},
      projection: {},
      aggregateId: ownerKey.aggregateId,
    },
  };
  expect(
    (await chain.registerNode({ ...binding, create: true })).result,
  ).toEqual({ _tag: 'Success', success: true });
  const original = {
    ...address,
    ...binding,
    commandName: 'receiveCommand',
    contractVersion: 1,
    payload: '{}',
    sessionId: 'sesn_ordering' as const,
    sessionIndex: 7,
    pushIndex: 1,
  };
  const fromNode = (
    await chain.admitFromAggregateNode({ commands: [original] })
  ).result;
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
      aggregateVersion: 2,
      commandName: 'requestProbe',
      payload: JSON.stringify({ reservationId: 'rsv_provider' }),
    },
  });
  expect(direct.result).toMatchObject({ success });
  expect((await chain.admitFromAggregateChain(recorded)).result).toEqual(first);
  expect(
    (await chain.admitFromAggregateNode({ commands: [original] })).result,
  ).toEqual(fromNode);

  const rows = await Promise.all([1, 2, 3, 4, 5].map(commandAt));

  expect(
    rows.map(row => {
      assert(row && row.origin !== 'subscription');
      return [row.aggregateVersion, row.origin, row.commandName];
    }),
  ).toEqual([
    [1, 'operation', 'changeAggregateReservation'],
    [2, 'session', 'receiveCommand'],
    [1, 'scheduled', 'expireScheduledReservation'],
    [2, 'direct', 'requestProbe'],
    [2, 'continuation', 'recordAggregateProbe'],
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
    operationIndex: 0,
  });
  expect(await commandAt(6)).toBeNull();
}, 20_000);

function acknowledgedIndex() {
  return subscriptionIndex(agentKey());
}

async function subscriptionIndex(key: ReturnType<typeof agentKey>) {
  const { result }: IRpcEnvelope<IRepoTableData> =
    await ownerHistory().getRepoTableRows({
      tableName: 'agentVersionChainFanoutSubscribers',
    });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
  const { agentName, agentVersion } = key;
  const subscriptions = result.success.rows.filter(
    row => row.agentName === agentName && row.agentVersion === agentVersion,
  );
  expect(subscriptions.length).toBeLessThanOrEqual(1);
  return subscriptions[0]?.acknowledgedAggregateIndex;
}

it('commits an empty import and preserves the active installation across eviction', async () => {
  expect((await agentRepo().initialize()).result).toEqual(ready);
  const installed = await state();
  expect(installed).toMatchObject({
    initialization: { status: 'ready', agentVersion: 1 },
    head: {
      aggregateIndex: 0,
      aggregateVersion: 1,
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

it('resumes a paged import through 120 and first receives 121 after enrollment', async () => {
  const initialize = AggregateAgentRepo.prototype.initialize;
  const background = vi
    .spyOn(AggregateAgentRepo.prototype, 'initialize')
    .mockRejectedValue(new Error('hold background installation'));
  // Both retained releases must participate before the root Chain's 64-command window fills.
  const secondOwner = await Effect.runPromise(
    getAggregateVersionRepo({ key: { ...ownerKey, aggregateVersion: 2 } }),
  );
  expect((await secondOwner.awaitStartup()).result).toMatchObject(success);
  for (let i = 1; i <= 118; i++) {
    const payload = JSON.stringify({
      ...reservation,
      reservationId: 'arv_' + i,
    });
    const result = await source().executeDirectCommand({
      command: { ...change, payload },
    });
    expect(result.result).toMatchObject({ success });
    if (i === 64) {
      await expect.poll(ownerTip).toBe(64);
      const firstOwner = await Effect.runPromise(
        getAggregateVersionRepo({ key: ownerKey }),
      );
      for (const owner of [firstOwner, secondOwner]) {
        expect((await owner.catchupCommands(64)).result).toMatchObject(success);
      }
      await expect
        .poll(async () => {
          await source().onAlarm();
          return aggregateChainRows('commandProgress');
        })
        .toMatchObject([{ compactedThroughIndex: 64 }]);
    }
  }
  await expect.poll(ownerTip).toBe(118);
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
  // Later pages can still delete or replace rows from a committed prefix.
  for (const [action, reservationId] of [
    ['delete', 'arv_2'],
    ['update', 'arv_3'],
  ]) {
    const payload = JSON.stringify({
      ...reservation,
      reservationId,
      action,
      expiresAt: now + 3000,
    });
    await source().executeDirectCommand({
      command: { ...change, payload },
    });
  }
  await expect.poll(ownerTip).toBe(120);
  const history = ownerHistory();
  const { result } = await history.getEvaluatedCommandPage({
    afterIndex: 119,
  });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
  const dispositionChainHash = result.success.rows[0]!.dispositionChainHash;

  // An alarm can resume the import as soon as the page fault is lifted.
  await env.BUCKET.put('agent-test/enrollment', 'before');
  await env.BUCKET.put('agent-test/import', 'resume');
  await expect(Promise.resolve(agentRepo().onAlarm())).rejects.toThrow(
    'Enrollment interrupted',
  );
  const installed = await state();
  expect(installed).toMatchObject({
    initialization: { status: 'enrolling' },
    head: { aggregateIndex: 120, dispositionChainHash },
    producer: 0,
  });
  expect(installed.occurrences).toHaveLength(117);
  expect(installed.occurrences).not.toContainEqual(
    expect.objectContaining({ resourceId: 'arv_2' }),
  );
  expect(installed.occurrences).toContainEqual({
    commandName: expiry.commandName,
    resourceId: 'arv_3',
    dueAt: now + 3000,
  });
  expect(await (await env.BUCKET.get('agent-test/offered'))?.json()).toEqual({
    agentName: expiry.agentName,
    agentVersion: 1,
    checkpoint: { caughtUpThrough: 120, dispositionChainHash },
  });
  expect(await acknowledgedIndex()).toBeUndefined();

  // Publish while enrollment is incomplete. Recovery must reuse the committed checkpoint.
  const payload = JSON.stringify({
    ...reservation,
    action: 'update',
    expiresAt: now + 2000,
  });
  await source().executeDirectCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(121);
  await evictDurableObject(agentRepo());
  await env.BUCKET.put('agent-test/import', 'forbid');
  await env.BUCKET.delete('agent-test/enrollment');
  const delivery = vi.spyOn(
    AggregateAgentRepo.prototype,
    'receiveAgentProjection',
  );
  background.mockRestore();
  expect((await agentRepo().initialize()).result).toEqual(ready);
  await history.onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(121);
  expect(delivery.mock.calls[0]![2].rows).toMatchObject([
    { aggregateIndex: 121 },
  ]);
  const active = await state();
  expect(active.initialization?.status).toBe('ready');
  expect(active.head?.aggregateIndex).toBe(121);
  expect(active.occurrences).toContainEqual({
    commandName: expiry.commandName,
    resourceId: 'arv_1',
    dueAt: now + 2000,
  });
}, 30000);

it('initializes existing rows, replaces keyed deadlines, and delivers under its own Agent identity', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  expect((await state()).occurrences).toMatchObject([
    { commandName: expiry.commandName, resourceId: 'arv_1', dueAt: now + 1000 },
  ]);
  vi.mocked(Date.now).mockReturnValue(reservation.expiresAt);
  const enqueue = await agentInputFixture(
    agentRepo(),
    'aggregateIndex',
  ).pauseEnqueue();
  const alarm = agentRepo().onAlarm();
  try {
    await expect.poll(enqueue.phase).toBe('selected');
    const payload = JSON.stringify({
      ...reservation,
      action: 'update',
      expiresAt: now + 2000,
    });
    await source().executeDirectCommand({
      command: { ...change, payload },
    });
    await expect.poll(ownerTip).toBe(2);
    await ownerHistory().onAlarm();
    await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(2);
  } finally {
    await enqueue.resume();
    await alarm;
  }
  expect((await state()).producer).toBe(0);
  expect((await state()).occurrences).toMatchObject([
    { commandName: expiry.commandName, resourceId: 'arv_1', dueAt: now + 2000 },
  ]);
  const publication = vi
    .spyOn(AggregateAgentRepo.prototype, 'receiveAgentProjection')
    .mockRejectedValue(new Error('hold publication'));
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  await agentRepo().onAlarm();
  await expect.poll(async () => (await state()).pending).toEqual([]);
  const [admitted] = await readChainInputs<IAdmission>('admission');
  if (!admitted) expect.fail('Expected the Agent delivery');
  expect(await state()).toMatchObject({
    occurrences: [],
    pending: [],
    producer: 1,
    head: { aggregateIndex: 2 },
  });
  publication.mockRestore();
  expect(
    (await source().admitFromAggregateAgentNode(admitted)).result,
  ).toMatchObject({ success: { agentVersion: 1, acknowledgedPushIndex: 1 } });
  expect(admitted.pushIndex).toBe(1);
  expect(admitted.command).toEqual({
    ...expiry,
    payload: JSON.stringify({ resourceId: 'arv_1', dueAt: now + 2000 }),
  });
  // The second owner release also implements this contract. This Agent belongs to version one.
  const progress = await aggregateChainRows('agentNodeProducers');
  const wrongOwner = await source().admitFromAggregateAgentNode({
    ...admitted,
    pushIndex: 2,
    command: { ...admitted.command, aggregateVersion: 2 },
  });
  expect(wrongOwner.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-grant-invalid' },
  });
  expect(await aggregateChainRows('agentNodeProducers')).toEqual(progress);
  expect(await commandAt(4)).toBeNull();
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(3);
  expect(await state()).toMatchObject({
    occurrences: [],
    pending: [],
    producer: 1,
  });
  const producer = { agentName: expiry.agentName, agentVersion: 1 };
  expect((await source().retireAgentVersion(producer)).result._tag).toBe(
    'Success',
  );
  expect(
    (await source().admitFromAggregateAgentNode(admitted)).result,
  ).toMatchObject(staleProducer);
  expect((await source().activateAgentVersion(producer)).result).toMatchObject(
    staleProducer,
  );
}, 20000);

// 1. Align the deadlines. 2. Hold history during one alarm. 3. Settle both expiries.
it('delivers both expiries in one alarm while Agent publication is pending', async () => {
  // 1. Give both reservations the same deadline.
  for (const reservationId of ['arv_1', 'arv_2']) {
    const payload = JSON.stringify({ ...reservation, reservationId });
    await source().executeDirectCommand({
      command: { ...change, payload },
    });
  }
  await expect.poll(ownerTip).toBe(2);
  expect((await agentRepo().initialize()).result).toEqual(ready);

  // 2. The second expiry can run before the first evaluation reaches the Agent.
  const publication = vi
    .spyOn(AggregateAgentRepo.prototype, 'receiveAgentProjection')
    .mockRejectedValue(new Error('hold publication'));
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await runInDurableObject(agentRepo(), instance => instance.onAlarm());
  await expect
    .poll(() => state())
    .toMatchObject({
      occurrences: [],
      pending: [],
      head: { aggregateIndex: 2 },
      producer: 2,
    });

  // 3. The Agent applies both evaluations without rearming either expiry.
  await expect.poll(ownerTip).toBe(4);
  publication.mockRestore();
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(4);
  await agentRepo().onAlarm();
  await expect
    .poll(() => state())
    .toMatchObject({
      occurrences: [],
      pending: [],
      producer: 2,
    });
  const owner = ownerHistory();
  expect(
    (await owner.getEvaluatedCommandPage({ afterIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      rows: ['arv_1', 'arv_2'].map((resourceId, index) => ({
        commandName: 'expireScheduledReservation',
        payload: JSON.stringify({ resourceId, dueAt: reservation.expiresAt }),
        pushIndex: index + 1,
        outcome: { _tag: 'Success' },
      })),
      lastIndex: 4,
    },
  });
}, 20000);

it('preserves an Aggregate deadline and frozen command across eviction', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  const payload = JSON.stringify({
    ...reservation,
    reservationId: 'arv_2',
    expiresAt: now + 2000,
  });
  await source().executeDirectCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(2);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  // Keep evaluation 3 from changing the checkpoint across the eviction.
  const publication = vi
    .spyOn(AggregateAgentRepo.prototype, 'receiveAgentProjection')
    .mockRejectedValue(new Error('hold publication'));
  await env.BUCKET.put(chainControl + 'admission-fault', 'after');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const recoveryErrors = observeAgentRecoveryErrors();
  await agentRepo().onAlarm();
  await expect
    .poll(recoveryErrors)
    .toContain('admission acknowledgement interrupted');
  const [offered] = await readChainInputs<IAdmission>('admission');
  if (offered === undefined) {
    expect.fail('Expected the committed Agent delivery');
  }
  const installed = await state();
  expect(installed.pending[0]).not.toHaveProperty('id');
  expect(installed.pending).toMatchObject([{ pushIndex: offered.pushIndex }]);
  expect(installed.occurrences).toMatchObject([{ resourceId: 'arv_2' }]);
  await evictDurableObject(agentRepo());
  expect(await state()).toEqual(installed);
  // The Agent advances its view while the delivery still awaits its acknowledgement.
  await expect.poll(ownerTip).toBe(3);
  publication.mockRestore();
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(3);
  const retryErrors = observeAgentRecoveryErrors();
  await agentRepo().onAlarm();
  await expect
    .poll(retryErrors)
    .toContain('admission acknowledgement interrupted');
  expect(await state()).toMatchObject({
    head: { aggregateIndex: 3 },
    pending: installed.pending,
    occurrences: installed.occurrences,
  });
  await env.BUCKET.delete(chainControl + 'admission-fault');
  const admissions = await chainInputRecords('admission');
  await env.BUCKET.delete(admissions.objects.map(({ key }) => key));
  await evictDurableObject(agentRepo());
  expect(await runDurableObjectAlarm(agentRepo())).toBe(true);
  await expect.poll(async () => (await state()).pending).toEqual([]);
  expect(await readChainInputs<IAdmission>('admission')).toEqual([offered]);
  expect(await commandAt(3)).toMatchObject({
    id: expect.stringMatching(commandId),
    pushIndex: offered.pushIndex,
  });
  expect(await commandAt(4)).toBeNull();
}, 20000);

// 1. Reject delivery. 2. Reopen the halt. 3. Lose cleanup acknowledgement. 4. Recover from SystemRepo.
it('halts a live Aggregate installation even when the rejected command name is empty', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  const repo = agentRepo();
  expect((await repo.initialize()).result).toEqual(ready);
  const fault = chainControl + 'admission-fault';
  await env.BUCKET.put(fault, 'before');
  vi.mocked(Date.now).mockReturnValue(reservation.expiresAt);
  const recoveryErrors = observeAgentRecoveryErrors();
  expect(await runDurableObjectAlarm(repo)).toBe(true);
  await expect.poll(recoveryErrors).toContain('admission unavailable');
  // 1 — Corrupt the frozen delivery before retry.
  await runInDurableObject(repo, ({ db }) =>
    db.run(
      sql`UPDATE commandDeliveryOutbox SET commandName = '', payload = 'unreadable'`,
    ),
  );
  await env.BUCKET.delete(fault);
  vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
  expect(await runDurableObjectAlarm(repo)).toBe(true);
  await expect
    .poll(async () => (await state()).initialization?.admissionFailure)
    .not.toBeNull();
  const halted = await state();
  expect(JSON.parse(halted.initialization!.admissionFailure!)).toMatchObject({
    ...agentKey(),
    commandName: '',
    resourceId: null,
    pushIndex: 1,
    code: 'command-admission-contract-unavailable',
  });
  expect(halted.initialization).toMatchObject({
    retirementPending: true,
    inputFailure: null,
  });
  // 2 — Restart without losing rejected work.
  await evictDurableObject(repo);
  expect(
    (
      await repo.initialize({
        expectedBinding: { aggregateVersion: 1, agentVersion: 1 },
        importAttempt: 1,
      })
    ).result,
  ).toEqual(ready);
  expect(await runDurableObjectAlarm(repo)).toBe(true);
  await expect.poll(acknowledgedIndex).toBeUndefined();
  expect(await commandAt(2)).toBeNull();
  expect((await state()).pending).toEqual(halted.pending);

  expect(
    (await repo.receiveAgentProjection(ownerKey, 1, { rows: [], lastIndex: 1 }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'agent-input-stopped' },
  });

  // 3 — Remove the idle Agent and interrupt the reply after commit.
  await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  Reflect.deleteProperty(agents, 'aggregate-expiry');
  const catalog = fixture();
  expect(
    (await catalog.acceptFixtureSystemSpec(makeSystemSpec({ system }))).result,
  ).toMatchObject(success);
  const initialize = AggregateAgentRepo.prototype.initialize;
  const cleanup = vi
    .spyOn(AggregateAgentRepo.prototype, 'initialize')
    .mockImplementationOnce(async function (this: AggregateAgentRepo, request) {
      const result = await initialize.call(this, request);
      expect(result.result).toEqual(ready);
      throw new Error('lost cleanup acknowledgement');
    });
  await expect(Promise.resolve(systemRepo().initialize())).rejects.toThrow(
    'lost cleanup acknowledgement',
  );
  expect(await state()).toMatchObject({
    initialization: {
      status: 'stopped',
      admissionFailure: null,
      inputFailure: null,
      materializedTables: '[]',
    },
    head: undefined,
    pending: [],
    occurrences: [],
    producer: 0,
  });
  // 4 — Only the catalog drives the retry.
  await evictDurableObject(catalog);
  await catalog.onAlarm();
  await expect.poll(() => cleanup.mock.calls.length).toBe(2);
  expect(cleanup.mock.calls[1]?.[0]).toEqual({
    expectedBinding: null,
    removedAgentVersion: 1,
  });
  expect((await state()).initialization?.status).toBe('stopped');
}, 20000);

it('rearms an identical deadline behind a frozen delivery in producer order', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  const repo = agentRepo();
  expect((await repo.initialize()).result).toEqual(ready);
  vi.mocked(Date.now).mockReturnValue(now + 5000);
  const fault = chainControl + 'admission-fault';
  const input = agentInputFixture(repo, 'aggregateIndex');
  const before = await state();
  await input.rejectDelivery();
  try {
    await expect(runDurableObjectAlarm(repo)).rejects.toThrow(
      'Failed query: insert into "commandDeliveryOutbox"',
    );
    expect(await state()).toEqual(before);
    expect(await readChainInputs<IAdmission>('admission')).toEqual([]);
  } finally {
    await input.restoreDelivery();
  }
  await evictDurableObject(repo);
  await env.BUCKET.put(fault, 'before');
  const recoveryErrors = observeAgentRecoveryErrors();
  expect(await runDurableObjectAlarm(repo)).toBe(true);
  await expect.poll(recoveryErrors).toContain('admission unavailable');
  const frozen = (await state()).pending;
  expect(frozen).toMatchObject([{ pushIndex: 1, payload: expiry.payload }]);
  for (const [offset, action] of ['delete', 'create'].entries()) {
    const payload = JSON.stringify({ ...reservation, action });
    await source().executeDirectCommand({
      command: { ...change, payload },
    });
    await expect.poll(ownerTip).toBe(offset + 2);
    await ownerHistory().onAlarm();
    await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(offset + 2);
    expect((await state()).pending).toEqual(frozen);
  }
  vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
  const retryErrors = observeAgentRecoveryErrors();
  expect(await runDurableObjectAlarm(repo)).toBe(true);
  await expect.poll(retryErrors).toContain('admission unavailable');
  expect((await state()).pending).toEqual([
    frozen[0],
    { ...frozen[0], pushIndex: 2 },
  ]);
  expect(await readChainInputs<IAdmission>('admission')).toMatchObject([
    { pushIndex: 1, command: expiry },
    { pushIndex: 1, command: expiry },
  ]);
  await env.BUCKET.delete(fault);
  vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
  await repo.onAlarm();
  await expect.poll(async () => (await state()).pending).toEqual([]);
  expect(await commandAt(4)).toMatchObject({
    pushIndex: 1,
    payload: expiry.payload,
  });
  expect(await commandAt(5)).toMatchObject({
    pushIndex: 2,
    payload: expiry.payload,
  });
  expect(await state()).toMatchObject({
    pending: [],
    producer: 2,
    occurrences: [],
  });
}, 20000);

// 1. Hold V1's reply. 2. Select V2. 3. Release before installing V2.
it('keeps an in-flight acknowledgement from crossing an Aggregate Agent replacement', async () => {
  const repo = agentRepo();
  const fault = chainControl + 'admission-fault';
  await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await repo.initialize()).result).toEqual(ready);
  // 1 — AggregateChain has admitted V1's command while the reply is held.
  await env.BUCKET.put(fault, 'hold');
  vi.mocked(Date.now).mockReturnValue(reservation.expiresAt);
  const wake = repo.onAlarm();
  const log = vi.spyOn(console, 'error');
  try {
    await expect
      .poll(() => env.BUCKET.head(chainControl + 'admitted'))
      .not.toBeNull();
    // 2 — The catalog selects V2 while the warm Repo still holds V1.
    Reflect.set(agents, expiry.agentName, aggregateExpiryV2);
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
  } finally {
    // 3 — Only installation can now discard the old outbox.
    await env.BUCKET.delete(fault);
    await wake;
  }
  await expect
    .poll(() => log.mock.calls)
    .toContainEqual([expect.stringContaining('agent-node-deployment-pending')]);
  expect((await state()).pending).toMatchObject([
    { agentVersion: 1, pushIndex: 1 },
  ]);
  await evictDurableObject(repo);
  expect((await systemRepo().initialize()).result).toEqual(initialized);
  expect(await state()).toMatchObject({
    initialization: { status: 'ready', agentVersion: 2 },
    producer: 0,
    pending: [],
  });
}, 20000);

it('keeps frozen delivery for invalid acknowledgements and acknowledges compacted positions without appending', async () => {
  const secondOwner = await Effect.runPromise(
    getAggregateVersionRepo({ key: { ...ownerKey, aggregateVersion: 2 } }),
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
  const fault = 'aggregate-agent-test/admission-fault';
  const expected = { agentVersion: 1, acknowledgedPushIndex: 1 };
  const view = agentInputFixture(agentRepo(), 'aggregateIndex');
  const projected = await view.read();
  for (const mode of ['wrong-version', 'short-checkpoint', 'malformed']) {
    await env.BUCKET.put(fault, mode);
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
        aggregateVersion: 1,
        commandName: expiry.commandName,
        contractVersion: 1,
        payload: expiry.payload,
      },
    ]);
    expect(frozen.producer).toBe(1);
    expect(frozen.initialization?.admissionFailure).toBeNull();
    expect((await view.read()).rows).toEqual(projected.rows);
    expect(
      await (await env.BUCKET.get('aggregate-agent-test/valid-reply'))?.json(),
    ).toEqual(expected);
  }
  const [submitted] = await readChainInputs<IAdmission>('admission');
  if (submitted === undefined) expect.fail('Missing original Agent submission');
  expect(submitted.command).not.toHaveProperty('id');
  await env.BUCKET.delete(fault);
  // The producer can discard its delivery before owner execution.
  await agentRepo().onAlarm();
  await expect
    .poll(() => state())
    .toMatchObject({
      head: { aggregateIndex: 1 },
      occurrences: [],
      pending: [],
      producer: 1,
    });
  expect(await acknowledgedIndex()).toBe(1);
  expect((await view.read()).rows).toEqual(projected.rows);
  expect(await aggregateChainRows('commandProgress')).toMatchObject([
    { admittedThroughIndex: 2, finalizedThroughIndex: 1 },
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
    occurrences: [],
    pending: [],
    producer: 1,
  });
  const key = agentKey();
  const page = await ownerHistory().getEvaluatedCommandPage({ afterIndex: 1 });
  if (page.result._tag === 'Failure') {
    expect.fail(JSON.stringify(page.result.failure));
  }
  expect(page.result.success.rows).toMatchObject([
    { pushIndex: 1, aggregateIndex: 2 },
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
      return aggregateChainRows('commandProgress');
    })
    .toMatchObject([{ compactedThroughIndex: 2 }]);
  const progress = await aggregateChainRows('commandProgress');
  expect(
    (await source().admitFromAggregateAgentNode(submitted)).result,
  ).toEqual({ _tag: 'Success', success: expected });
  const producers = await aggregateChainRows('agentNodeProducers');
  const changed = await source().admitFromAggregateAgentNode({
    ...submitted,
    command: { ...submitted.command, payload: submitted.command.payload + ' ' },
  });
  expect(changed.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'node-admission-conflict' },
  });
  expect(await aggregateChainRows('agentNodeProducers')).toEqual(producers);
  expect(
    (await source().admitFromAggregateAgentNode({ ...submitted, pushIndex: 3 }))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-agent-producer-index-invalid' },
  });
  expect(await aggregateChainRows('commandProgress')).toEqual(progress);
  expect(await commandAt(3)).toBeNull();
  const next = { agentName: key.agentName, agentVersion: 2 };
  expect((await source().activateAgentVersion(next)).result).toMatchObject(
    success,
  );
  for (const pushIndex of [1, 2]) {
    expect(
      (await source().admitFromAggregateAgentNode({ ...submitted, pushIndex }))
        .result,
    ).toMatchObject(staleProducer);
  }

  // Both producers use position 1. Replay V1's actual reply after V2 has replaced it.
  Reflect.set(agents, expiry.agentName, aggregateExpiryV2);
  expect(
    (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
      .result,
  ).toMatchObject(success);
  await evictDurableObject(agentRepo());
  expect((await systemRepo().initialize()).result).toMatchObject(initialized);
  await env.BUCKET.put(fault, 'previous');
  const retryErrors = observeAgentRecoveryErrors();
  await agentRepo().onAlarm();
  await expect
    .poll(retryErrors)
    .toContain('command-delivery-checkpoint-invalid');
  expect((await state()).pending).toMatchObject([
    { agentVersion: 2, pushIndex: 1 },
  ]);
  await env.BUCKET.delete(fault);
  vi.mocked(Date.now).mockReturnValue(Date.now() + 1000);
  await agentRepo().onAlarm();
  await expect.poll(async () => (await state()).pending).toEqual([]);
}, 20000);

const otherOwners = [
  ['System', { systemId: 'sys_other' }],
  ['Aggregate', { aggregateName: 'other' }],
  ['Aggregate ID', { aggregateId: 'acc_other' }],
  ['Aggregate version', { aggregateVersion: 2 }],
] as const;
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
  Schema.toType(EvaluatedAggregateCommandSchema),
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
  await env.BUCKET.put(chainControl + 'lose-retirement-reply', '');
  Reflect.deleteProperty(agents, expiry.agentName);
  expect(
    (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
      .result,
  ).toMatchObject(success);
  await expect(Promise.resolve(systemRepo().initialize())).rejects.toThrow(
    'lost retirement acknowledgement',
  );

  // 2 — The successor reuses the address and starts a fresh producer.
  Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV2);
  const accepted = await fixture().acceptFixtureSystemSpec(
    makeSystemSpec({ system }),
  );
  expect(accepted.result).toMatchObject(success);
  await evictDurableObject(agentRepo());
  expect((await systemRepo().initialize()).result).toMatchObject(success);
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(1);
  await env.BUCKET.put(chainControl + 'admission-fault', 'before');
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
        expectedBinding: { aggregateVersion: 1, agentVersion: 1 },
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
            tableName: 'pendingAggregateAgentRetirements',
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

  const aggregateIndex = frozen.head.aggregateIndex + 1;
  const id = 'cmd_agent-account_01925cc0-0000-7000-8000-000000000001';
  const dispositionChainHash = advanceDispositionChainHash({
    previousDispositionChainHash: frozen.head.dispositionChainHash,
    aggregateIndex,
    commandId: id,
    outcome,
  });
  // 4 — V1 and V2 both used pushIndex 1. Only the V2 admission reply can clear this delivery.
  const command = decodeEvaluated({
    ...expiry,
    origin: 'scheduled',
    id,
    pushIndex: 1,
    aggregateIndex,
    outcome,
    dispositionChainHash,
    operations: [],
  });
  const page = { rows: [command], lastIndex: aggregateIndex };

  for (let attempt = 0; attempt < 2; attempt++) {
    expect(
      (await agentRepo().receiveAgentProjection(ownerKey, 2, page)).result,
    ).toMatchObject(success);
    expect(await state()).toMatchObject({
      head: { aggregateIndex, dispositionChainHash },
      producer: frozen.producer,
      occurrences: [],
      pending: frozen.pending,
    });
  }
}, 20000);

it('rejects a repeated evaluation with a conflicting head hash', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  const before = await state();
  const { result } = await ownerHistory().getEvaluatedCommandPage({
    afterIndex: 0,
  });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
  const conflict = {
    ...result.success.rows[0]!,
    dispositionChainHash: genesisDispositionChainHash(),
  };
  const reply = await agentRepo().receiveAgentProjection(ownerKey, 1, {
    rows: [conflict],
    lastIndex: 1,
  });
  expect(reply.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'agent-node-checkpoint-conflict' },
  });
  expect(await state()).toEqual(before);
  expect(await acknowledgedIndex()).toBe(1);
});

describe('Agent delivery through 43', () => {
  const receive = AggregateAgentRepo.prototype.receiveAgentProjection;
  const deliver = (page: Parameters<typeof receive>[2]) =>
    runInDurableObject(agentRepo(), (repo: AggregateAgentRepo) =>
      receive.call(repo, ownerKey, 1, page),
    );
  const refused = (code: string) => ({ _tag: 'Failure', failure: { code } });

  beforeEach(async () => {
    const repo = agentRepo();
    expect((await repo.initialize()).result).toEqual(ready);
    // Only manual delivery calls the original implementation while automatic fanout is blocked.
    vi.spyOn(
      AggregateAgentRepo.prototype,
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
    await expect.poll(ownerTip).toBe(43);
    const { prefix } = await readAgentInputPages(ownerHistory());
    expect((await deliver(prefix)).result).toMatchObject(success);
    expect((await state()).head?.aggregateIndex).toBe(40);
    aggregateExpiryScheduleState.attempts = [];
  });

  it('retries a storage failure at 42 from the verified prefix', async () => {
    const { page } = await readAgentInputPages(ownerHistory());
    const input = agentInputFixture(agentRepo(), 'aggregateIndex');
    const before = await input.read();
    expect(
      (await deliver({ ...page, rows: page.rows.slice(1) })).result,
    ).toMatchObject(refused('session-replay-gap'));
    expect(await input.read()).toEqual(before);

    await input.rejectCheckpoint();
    await expect(Promise.resolve(deliver(page))).rejects.toThrow(
      'materializationHead',
    );
    await input.restoreCheckpoint();
    const committed = await input.read();
    expect(committed).toMatchObject({
      head: {
        aggregateIndex: 41,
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
    expect(aggregateExpiryScheduleState.attempts).toEqual([
      now + 1000,
      now + 2000,
      now + 2000,
      now + 3000,
    ]);
    expect(await input.read()).toMatchObject({
      head: {
        aggregateIndex: 43,
        dispositionChainHash: page.rows[2]!.dispositionChainHash,
      },
      occurrences: [{ resourceId: 'arv_1', dueAt: now + 3000 }],
      rows: [{ id: 'arv_1', expiresAt: now + 3000 }],
    });
  });

  it('preserves the input failure when the Chain rejects earlier frozen work', async () => {
    const repo = agentRepo();
    const fault = chainControl + 'admission-fault';
    await env.BUCKET.put(fault, 'before');
    vi.mocked(Date.now).mockReturnValue(now + 40);
    const recoveryErrors = observeAgentRecoveryErrors();
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    await expect.poll(recoveryErrors).toContain('admission unavailable');
    {
      const { page } = await readAgentInputPages(ownerHistory());
      aggregateExpiryScheduleState.failAt = now + 2000;
      expect((await deliver(page)).result).toMatchObject(
        refused('agent-input-stopped'),
      );
    }
    const inputFailure = (await state()).initialization!.inputFailure;
    expect(JSON.parse(inputFailure!)).toMatchObject({ aggregateIndex: 42 });
    // Corrupt only the deadline. AggregateChain must validate the actual submission.
    await runInDurableObject(repo, ({ db }) =>
      db.run(
        sql`UPDATE commandDeliveryOutbox SET payload = '{"resourceId":"arv_1","dueAt":"invalid"}'`,
      ),
    );
    await env.BUCKET.delete(fault);
    await evictDurableObject(repo);
    const log = vi.spyOn(console, 'error');
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    await expect
      .poll(async () => (await state()).initialization?.admissionFailure)
      .not.toBeNull();
    await expect.poll(acknowledgedIndex).toBeUndefined();
    const diagnostic = {
      ...agentKey(),
      commandName: expiry.commandName,
      resourceId: 'arv_1',
      pushIndex: 1,
      code: 'aggregate-chain-command-invalid',
      message: expect.any(String),
    };
    expect(log).toHaveBeenCalledWith(
      '[zerospin] Agent admission stopped',
      diagnostic,
    );
    await expect
      .poll(() => state())
      .toMatchObject({
        initialization: { inputFailure, retirementPending: false },
        producer: 1,
        head: { aggregateIndex: 41 },
        pending: [{ pushIndex: 1 }],
        occurrences: [{ dueAt: reservation.expiresAt }],
      });
    const stopped = await state();
    expect(JSON.parse(stopped.initialization!.admissionFailure!)).toEqual(
      diagnostic,
    );
    await evictDurableObject(repo);
    vi.mocked(Date.now).mockReturnValue(now + 3000);
    expect(
      (
        await repo.initialize({
          expectedBinding: { aggregateVersion: 1, agentVersion: 1 },
          importAttempt: 1,
        })
      ).result,
    ).toEqual(ready);
    await repo.onAlarm();
    expect(await state()).toEqual(stopped);
    expect(await commandAt(44)).toBeNull();
    expect(await readChainInputs<IAdmission>('admission')).toHaveLength(2);
  }, 20000);

  it('stops live input at 42 and retires independently of the producer', async () => {
    const repo = agentRepo();
    const history = ownerHistory();
    const { page } = await readAgentInputPages(history);
    const input = agentInputFixture(repo, 'aggregateIndex');
    const stopped = refused('agent-input-stopped');
    // Freeze the occurrence at 40 before a different deadline commits at 41.
    await env.BUCKET.put(chainControl + 'admission-fault', 'before');
    vi.mocked(Date.now).mockReturnValue(now + 40);
    const recoveryErrors = observeAgentRecoveryErrors();
    expect(await runDurableObjectAlarm(repo)).toBe(true);
    await expect.poll(recoveryErrors).toContain('admission unavailable');
    const frozen = (await state()).pending;
    expect(frozen).toMatchObject([{ pushIndex: 1 }]);

    await env.BUCKET.put('agent-test/lose-retirement', '');
    const log = vi.spyOn(console, 'error');
    aggregateExpiryScheduleState.failAt = now + 2000;
    {
      expect((await deliver(page)).result).toMatchObject(stopped);
      aggregateExpiryScheduleState.failAt = null;
      const diagnostic = {
        ...agentKey(),
        aggregateIndex: 42,
        commandName: expiry.commandName,
        resourceId: 'arv_1',
        message: expect.stringContaining('Invalid reservation deadline'),
      };
      const committed = await input.read();
      expect(committed).toMatchObject({
        head: {
          aggregateIndex: 41,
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
    vi.mocked(
      AggregateAgentRepo.prototype.receiveAgentProjection,
    ).mockRestore();

    // The lost retirement reply cannot prevent either occurrence from draining.
    await env.BUCKET.delete(chainControl + 'admission-fault');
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
        head: { aggregateIndex: 41 },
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
          expectedBinding: { aggregateVersion: 1, agentVersion: 1 },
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
      expect(aggregateExpiryScheduleState.attempts).toEqual([
        now + 1000,
        now + 2000,
      ]);
    }
    // Redeploy the same version alongside a second subscriber. Only the latter
    // and the retained release's Actor should advance with the next update.
    await expect.poll(ownerTip).toBe(45);
    const name = 'additional-expiry';
    Reflect.set(agents, name, { ...aggregateExpiryV1, agentName: name });
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
    expect((await systemRepo().initialize()).result).toMatchObject(initialized);
    const sibling = agentRepo(ownerKey.aggregateId, name);
    expect((await sibling.initialize()).result).toEqual(ready);
    const actorKey = {
      ...ownerKey,
      aggregateVersion: 2,
      actorName: 'viewer',
      actorVersion: 1,
      identity: { userId: 'one' },
    };
    const actor = env.AGENT_TEST_AGGREGATE_ACTOR_V2.getByName(
      Effect.runSync(aggregateActorVersionRepoNameUtils.makeName(actorKey)),
    );
    const aggregateSessionLock = makeAggregateSessionLock({
      ...actorKey,
      identity: viewerV1.authentication.identity,
      sessionName: 'viewer',
      claimsSchema: viewerV1.claimsSchema,
      contracts: viewerV1.contracts,
      models: viewerV1.exposedModels,
      modelNames: [],
    });
    // This membership-free Viewer needs an open Session to follow the release.
    const upgrade = await actor.fetch(
      'https://internal/ws-aggregate-session-commands',
      {
        headers: {
          Upgrade: 'websocket',
          'x-zerospin-admission': JSON.stringify({
            kind: 'aggregateActor',
            aggregateName: actorKey.aggregateName,
            aggregateId: actorKey.aggregateId,
            aggregateVersion: actorKey.aggregateVersion,
            nodeId: null,
            claims: {
              identity: actorKey.identity,
              aggregateId: actorKey.aggregateId,
              claims: {},
              identityBindings: {},
              projection: {},
            },
            aggregateSessionLock,
          }),
        },
      },
    );
    assert(upgrade.status === 101 && upgrade.webSocket);
    const socket = upgrade.webSocket;
    using actorSession = {
      socket,
      [Symbol.dispose]: () => {
        if (socket.readyState === WebSocket.OPEN) socket.close();
      },
    };
    actorSession.socket.accept();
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
    const actorHistory = env.AGENT_TEST_AGGREGATE_HISTORY_V2.getByName(
      Effect.runSync(
        aggregateVersionChainNameUtils.makeName({
          ...ownerKey,
          aggregateVersion: 2,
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
      .toMatchObject({ aggregateIndex: 46 });
    await expect
      .poll(() => readMaterializationHead(actor), { timeout: 4000 })
      .toMatchObject({ aggregateIndex: 46 });
    expect((await state()).head?.aggregateIndex).toBe(41);
    expect(await acknowledgedIndex()).toBeUndefined();

    Reflect.set(agents, expiry.agentName, aggregateExpiryV2);
    expect(
      (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result,
    ).toMatchObject(success);
    await evictDurableObject(repo);
    expect((await systemRepo().initialize()).result).toMatchObject(initialized);
    expect(await state()).toMatchObject({
      head: { aggregateIndex: 46, agentVersion: 2 },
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
    { ...expiry, aggregateVersion: 2 },
  ];
  let previousDispositionChainHash = genesisDispositionChainHash();
  const rows = Array.from({ length: 65 }, (_, offset) => {
    const aggregateIndex = offset + 1;
    const id = `cmd_pending_${aggregateIndex}`;
    const dispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash,
      aggregateIndex,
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
      aggregateIndex,
      outcome,
      dispositionChainHash,
      operations: [],
    });
  });
  const history = ownerHistory();
  const delivery = vi
    .spyOn(AggregateAgentRepo.prototype, 'receiveAgentProjection')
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
      aggregateIndex: 65,
      dispositionChainHash: previousDispositionChainHash,
    },
    occurrences: [],
    producer: 0,
    pending: [],
  });
}, 20000);

// 1. Lose the subscription reply. 2. Push before readiness. 3. Resume and evict.
it('resumes subscription at the committed import and applies an overdue cancellation before the first alarm', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV2);
  const catalog = systemRepo();
  const accepted = await fixture().acceptFixtureSystemSpec(
    makeSystemSpec({ system }),
  );
  expect(accepted.result).toMatchObject(success);
  await evictDurableObject(agentRepo());
  // 1. The overdue import commits while version 1 still owns admission.
  await env.BUCKET.put('agent-test/enrollment', 'after');
  await expect(Promise.resolve(catalog.initialize())).rejects.toThrow(
    'Lost enrollment reply',
  );
  expect(await state()).toMatchObject({
    initialization: { status: 'enrolling' },
    head: { aggregateIndex: 1 },
    occurrences: [{ resourceId: 'arv_1', dueAt: now + 1000 }],
    producer: 0,
  });
  expect(await aggregateChainRows('agentNodeProducers')).toMatchObject([
    { agentVersion: 1 },
  ]);
  expect(await acknowledgedIndex()).toBe(1);

  // 2. Early delivery leaves both cursors at the import.
  const delivery = vi.spyOn(
    AggregateAgentRepo.prototype,
    'receiveAgentProjection',
  );
  const payload = JSON.stringify({ ...reservation, action: 'delete' });
  await source().executeDirectCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(2);
  await ownerHistory().onAlarm();
  await expect.poll(() => delivery.mock.calls.length).toBeGreaterThan(0);
  expect(await acknowledgedIndex()).toBe(1);
  expect((await state()).head?.aggregateIndex).toBe(1);
  await evictDurableObject(agentRepo());
  vi.mocked(Date.now).mockReturnValue(now + 3000);
  // 3. Redelivery cancels the wake before the first ready alarm.
  await env.BUCKET.delete('agent-test/enrollment');
  await env.BUCKET.put('agent-test/import', 'forbid');
  expect((await catalog.initialize()).result).toEqual(initialized);
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(2);
  expect(await state()).toMatchObject({
    initialization: { status: 'ready' },
    head: { aggregateIndex: 2 },
    occurrences: [],
    producer: 0,
  });
  await evictDurableObject(agentRepo());
  await agentRepo().onAlarm();
  expect(await readChainInputs<IAdmission>('admission')).toEqual([]);
  expect(await state()).toMatchObject({
    occurrences: [],
    pending: [],
    producer: 0,
  });
}, 20000);

// 1. Hold cancellation. 2. Run expiry. 3. Check execution and resume delivery.
it('admits the local expiry during publication lag and refuses it after cancellation', async () => {
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  // 1. The owner has published the deletion but the Agent delivery waits.
  const publication = vi
    .spyOn(AggregateAgentRepo.prototype, 'receiveAgentProjection')
    .mockRejectedValue(new Error('hold publication'));
  const payload = JSON.stringify({ ...reservation, action: 'delete' });
  await source().executeDirectCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(2);
  await ownerHistory().onAlarm();
  await expect.poll(() => publication.mock.calls.length).toBeGreaterThan(0);
  // 2. The local schedule still contains the expiry.
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await agentRepo().onAlarm();
  await expect
    .poll(() => state())
    .toMatchObject({
      head: { aggregateIndex: 1 },
      occurrences: [],
      producer: 1,
      pending: [],
    });
  // 3. The contract refuses the stale attempt without a mutation.
  await expect.poll(ownerTip).toBe(3);
  const owner = ownerHistory();
  expect(
    (await owner.getEvaluatedCommandPage({ afterIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      rows: [
        {
          ...expiry,
          pushIndex: 1,
          outcome: {
            _tag: 'Failure',
            failure: { code: 'reservation-not-selected' },
          },
          operations: [],
        },
      ],
      lastIndex: 3,
    },
  });
  expect(await readChainInputs<IAdmission>('admission')).toHaveLength(1);
  publication.mockRestore();
  await ownerHistory().onAlarm();
  await expect.poll(acknowledgedIndex, { timeout: 4000 }).toBe(3);
  expect(await state()).toMatchObject({
    head: { aggregateIndex: 3 },
    occurrences: [],
    pending: [],
    producer: 1,
  });
}, 20000);

it.each([
  'explicit initialization',
  'same-hash registration followed by supersession',
])(
  'retries a failed installation on a later Aggregate on %s',
  async retry => {
    const catalog = systemRepo();
    expect((await catalog.initialize()).result).toEqual(initialized);
    const log = vi.spyOn(console, 'error');
    aggregateExpiryScheduleState.fail = true;
    await source().executeDirectCommand({
      command: { ...change, payload: createPayload },
    });
    await expect.poll(ownerTip).toBe(1);
    await source().onAlarm();
    await expect
      .poll(() => log.mock.calls, { timeout: 4000 })
      .toContainEqual([
        '[zerospin] Agent import failed',
        expect.objectContaining(agentKey()),
      ]);
    const failedImport = (await state()).initialization;
    expect(failedImport).toMatchObject({
      status: 'initializationFailed',
      retirementPending: false,
    });
    const diagnostic = JSON.parse(failedImport!.inputFailure!);
    expect(diagnostic).toEqual({
      ...agentKey(),
      aggregateIndex: 1,
      commandName: expiry.commandName,
      resourceId: reservation.reservationId,
      message: expect.stringContaining('Invalid reservation deadline'),
    });
    expect(log).toHaveBeenCalledWith(
      '[zerospin] Agent import failed',
      diagnostic,
    );
    if (retry === 'explicit initialization') {
      expect(
        (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
          .result,
      ).toMatchObject(success);
      expect((await catalog.initialize('test-system')).result).toEqual({
        _tag: 'Success',
        success: [expect.stringContaining(ownerKey.aggregateId)],
      });
      expect((await state()).initialization?.importAttempt).toBeGreaterThan(0);
    }
    aggregateExpiryScheduleState.fail = false;
    await evictDurableObject(agentRepo());
    await agentRepo().onAlarm();
    expect((await state()).initialization?.status).toBe('initializationFailed');
    if (retry === 'explicit initialization') {
      // Repeating the deployment's readiness check cannot grant a new import.
      const failed = await state();
      expect((await catalog.initialize('test-system')).result).toEqual({
        _tag: 'Success',
        success: [expect.stringContaining(ownerKey.aggregateId)],
      });
      expect(await state()).toEqual(failed);
      expect((await catalog.initialize()).result).toEqual(initialized);
    } else {
      const deployment = fixture();
      await deployment.onAlarm();
      expect(
        (await deployment.acceptFixtureSystemSpec(makeSystemSpec({ system })))
          .result._tag,
      ).toBe('Success');
      expect(await deployment.getRecoveryAlarm()).not.toBeNull();
      // The new catalog drops Aggregate V2 but keeps the failed V1 Agent selected.
      const next = makeSystem({
        name: system.name,
        aggregates: {
          'agent-account': {
            releases: { 1: system.aggregates['agent-account'].releases[1] },
            agents,
          },
        },
      });
      expect(
        (
          await deployment.acceptFixtureSystemSpec(
            makeSystemSpec({ system: next }),
          )
        ).result._tag,
      ).toBe('Success');
      await evictDurableObject(deployment);
      await deployment.onAlarm();
    }
    await expect
      .poll(() => state())
      .toMatchObject({
        initialization: {
          status: 'ready',
          agentVersion: 1,
          inputFailure: null,
          error: null,
        },
        occurrences: [{ resourceId: 'arv_1', dueAt: now + 1000 }],
      });
  },
  20000,
);

it.each(['returned', 'lost'])(
  'recovers an activation without repeating a failed explicit retry (%s failure reply)',
  async reply => {
    await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
    const catalog = systemRepo();
    expect((await catalog.initialize()).result).toEqual(initialized);
    const second = 'acc_second';
    aggregateExpiryScheduleState.fail = true;
    for (const aggregateId of [ownerKey.aggregateId, second]) {
      const chain = source(aggregateId);
      expect(
        (
          await chain.executeDirectCommand({
            command: { ...change, aggregateId, payload: createPayload },
          })
        ).result,
      ).toMatchObject({ success });
      const history = await Effect.runPromise(
        getAggregateVersionChain({ key: { ...ownerKey, aggregateId } }),
      );
      await expect
        .poll(
          async () =>
            (
              await history.getEvaluatedCommandPage({
                afterIndex: 0,
                maxIndex: 0,
              })
            ).result,
        )
        .toMatchObject({ success: { lastIndex: 1 } });
      await chain.onAlarm();
      await expect
        .poll(
          async () =>
            (await state(agentRepo(aggregateId))).initialization?.status,
        )
        .toBe('initializationFailed');
    }

    // Only the second Aggregate has corrected rows when the deployment retries.
    aggregateExpiryScheduleState.fail = false;
    aggregateExpiryScheduleState.failAt = reservation.expiresAt;
    const payload = JSON.stringify({
      ...reservation,
      action: 'update',
      expiresAt: now + 2000,
    });
    expect(
      (
        await source(second).executeDirectCommand({
          command: { ...change, aggregateId: second, payload },
        })
      ).result,
    ).toMatchObject({ success });
    const fault = chainControl + 'lose-activation-reply/' + second;
    await env.BUCKET.put(fault, '');
    const initialize = AggregateAgentRepo.prototype.initialize;
    const retry = vi
      .spyOn(AggregateAgentRepo.prototype, 'initialize')
      .mockImplementation(async function (this: AggregateAgentRepo, ...args) {
        const response = await initialize.apply(this, args);
        if (reply === 'lost' && this.key.aggregateId === ownerKey.aggregateId) {
          throw new Error('lost failed import reply');
        }
        return response;
      });
    await expect(Promise.resolve(catalog.initialize())).rejects.toThrow(
      reply === 'lost'
        ? 'lost failed import reply'
        : 'activation acknowledgement interrupted',
    );
    expect(retry).toHaveBeenCalledTimes(2);
    retry.mockRestore();
    expect((await state(agentRepo(second))).initialization?.status).toBe(
      'activating',
    );
    const failed = await state();
    expect(failed.initialization?.status).toBe('initializationFailed');

    // Correct the first owner before alarm recovery. Only a new explicit retry may import it.
    expect(
      (
        await source().executeDirectCommand({
          command: { ...change, payload },
        })
      ).result,
    ).toMatchObject({ success });
    await expect.poll(ownerTip).toBe(2);
    await env.BUCKET.delete(fault);
    await evictDurableObject(agentRepo());
    await evictDurableObject(fixture());
    const recovery = vi.spyOn(AggregateAgentRepo.prototype, 'initialize');
    await fixture().onAlarm();
    await expect
      .poll(() =>
        recovery.mock.settledResults.filter(
          result => result.type === 'fulfilled',
        ),
      )
      .toHaveLength(2);
    expect((await state(agentRepo(second))).initialization?.status).toBe(
      'ready',
    );
    expect(await state()).toEqual(failed);
    expect((await catalog.initialize()).result).toEqual(initialized);
    expect(await state()).toMatchObject({
      initialization: { status: 'ready' },
      occurrences: [{ dueAt: now + 2000 }],
    });
  },
  20000,
);

it('skips the active Agent when its AggregateChain restarts', async () => {
  expect((await source().awaitStartup()).result).toMatchObject(success);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  await evictDurableObject(source());
  await evictDurableObject(agentRepo());
  const initialize = vi.spyOn(AggregateAgentRepo.prototype, 'initialize');
  await source().onAlarm();
  // Drain the cold Chain's background RPCs before checking the receiving Worker.
  await evictDurableObject(source());
  expect(initialize).not.toHaveBeenCalled();
});

it('leaves a covered replacement to SystemRepo on cold AggregateChain startup', async () => {
  await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  const catalog = systemRepo();
  await source().onAlarm();
  await expect
    .poll(async () => (await state()).initialization?.status)
    .toBe('ready');
  await evictDurableObject(source());
  await evictDurableObject(agentRepo());
  Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV2);
  expect(
    (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
      .result,
  ).toMatchObject(success);
  const initialize = vi.spyOn(AggregateAgentRepo.prototype, 'initialize');
  const observe = 'agent-test/observe-startup';
  await env.BUCKET.put(observe, '');
  await source().onAlarm();
  await expect
    .poll(async () =>
      (await env.BUCKET.get(observe + '/' + address.aggregateId))?.json(),
    )
    .toEqual([]);
  expect(initialize).not.toHaveBeenCalled();
  expect((await catalog.initialize()).result).toEqual(initialized);
  expect(initialize).toHaveBeenCalledTimes(1);
  expect((await state()).initialization).toMatchObject({
    agentVersion: 2,
    status: 'ready',
  });
});

it('retries only the missing acknowledgement after 999 of 1,000 simulated installations succeed', async () => {
  await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  const catalog = systemRepo();
  const ids = Array.from({ length: 1000 }, (_, index) => 'acc_batch_' + index);
  for (const aggregateId of ids) {
    const registered = await catalog.registerAggregate({
      aggregateName: address.aggregateName,
      aggregateId,
    });
    expect(registered.result).toMatchObject(success);
  }

  // Simulate replies in the receiving Worker. The two-Chain case below
  // exercises the real imports and counts successful activation calls.
  const calls: string[] = [];
  const active = new Set<string>();
  let unavailable: string | null = 'acc_batch_123';
  vi.spyOn(AggregateAgentRepo.prototype, 'initialize').mockImplementation(
    async function (this: AggregateAgentRepo) {
      const { aggregateId } = this.key;
      calls.push(aggregateId);
      const error = aggregateId === unavailable ? 'invalid deadline' : null;
      if (!error) active.add(aggregateId);
      return {
        result: { _tag: 'Success', success: error },
        telemetry: { spans: [], logs: [], links: [] },
      };
    },
  );
  const agentName = 'additional-expiry';
  Reflect.set(agents, agentName, { ...aggregateExpiryV1, agentName });
  const candidate = makeSystemSpec({ system });
  expect(
    (await fixture().acceptFixtureSystemSpec(candidate)).result,
  ).toMatchObject(success);
  expect((await catalog.initialize()).result).toEqual({
    _tag: 'Success',
    success: [expect.stringContaining(unavailable)],
  });
  expect(calls.sort()).toEqual(ids.sort());
  expect(active).toEqual(new Set(ids.filter(id => id !== unavailable)));

  await evictDurableObject(fixture());
  calls.length = 0;
  unavailable = null;
  expect(
    (await fixture().acceptFixtureSystemSpec(candidate)).result,
  ).toMatchObject(success);
  expect((await catalog.initialize()).result).toEqual(initialized);
  expect(calls).toEqual(['acc_batch_123']);
  expect(active).toEqual(new Set(ids));
  calls.length = 0;
  expect((await catalog.initialize()).result).toEqual(initialized);
  expect(calls).toEqual([]);
}, 30000);

// 1. Subscribe to V1. 2. Fail the V2 import. 3. Drain V1 and check its grant.
it('retires the original Aggregate owner subscription before the new owner import succeeds', async () => {
  // 1 — Establish a cursor on the original AggregateVersionChain.
  await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  await expect.poll(acknowledgedIndex).toBe(1);

  // 2 — A failed new import leaves the V1 producer active.
  Reflect.set(agents, expiry.agentName, {
    ...aggregateExpiryV2,
    aggregateVersion: 2,
  });
  expect(
    (await fixture().acceptFixtureSystemSpec(makeSystemSpec({ system })))
      .result,
  ).toMatchObject(success);
  await evictDurableObject(agentRepo());
  aggregateExpiryScheduleState.fail = true;
  expect((await systemRepo().initialize()).result).toEqual({
    _tag: 'Success',
    success: [expect.stringContaining(expiry.agentName)],
  });
  expect((await state()).initialization?.status).toBe('initializationFailed');

  // 3 — Subscription retirement must not close the admission grant.
  await evictDurableObject(fixture());
  await fixture().onAlarm();
  await expect
    .poll(() => subscriptionIndex(agentKey(expiry.agentName, 1)))
    .toBeUndefined();
  expect(
    (
      await source().admitFromAggregateAgentNode({
        source: {
          systemId: ownerKey.systemId,
          ...address,
          agentName: expiry.agentName,
        },
        pushIndex: 1,
        command: { ...expiry },
      })
    ).result,
  ).toMatchObject({ success: { agentVersion: 1, acknowledgedPushIndex: 1 } });
}, 20000);

// 1. Admit V1. 2. Pause removal. 3. Lose the reply. 4. Recover after eviction.
it('retries Aggregate retirement after the Chain commits and the reply is lost', async () => {
  await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  await source().executeDirectCommand({
    command: { ...change, payload: createPayload },
  });
  await expect.poll(ownerTip).toBe(1);
  expect((await agentRepo().initialize()).result).toEqual(ready);
  // 1 — Observe the admitted command independently of execution.
  const old: IAdmission = {
    source: {
      systemId: ownerKey.systemId,
      ...address,
      agentName: expiry.agentName,
    },
    pushIndex: 1,
    command: expiry,
  };
  expect(
    (await source().admitFromAggregateAgentNode(old)).result,
  ).toMatchObject(success);
  const admitted = await commandAt(2);
  expect(admitted).toMatchObject({ agentVersion: 1, pushIndex: 1 });
  const retirement = { agentName: expiry.agentName, agentVersion: 1 };
  // 2 — Withhold the Chain transition.
  const hold = 'agent-test/hold-retirement';
  await env.BUCKET.put(hold, '');
  await env.BUCKET.put(chainControl + 'lose-retirement-reply', '');
  Reflect.deleteProperty(agents, 'aggregate-expiry');
  const accepted = await fixture().acceptFixtureSystemSpec(
    makeSystemSpec({ system }),
  );
  expect(accepted.result).toMatchObject(success);
  const catalog = systemRepo();
  let finished = false;
  const interrupted = Promise.resolve(catalog.initialize()).finally(() => {
    finished = true;
  });
  try {
    await expect
      .poll(async () => (await env.BUCKET.get('agent-test/retiring'))?.json())
      .toEqual(retirement);
    expect(finished).toBe(false);
  } finally {
    await env.BUCKET.delete(hold);
  }
  // 3 — The fence holds before SystemRepo has the reply.
  await expect(interrupted).rejects.toThrow('lost retirement acknowledgement');
  expect(
    (await source().activateAgentVersion(retirement)).result,
  ).toMatchObject(staleProducer);
  expect(
    (await source().admitFromAggregateAgentNode({ ...old, pushIndex: 2 }))
      .result,
  ).toMatchObject(staleProducer);
  // 4 — Retry the same retirement.
  await evictDurableObject(fixture());
  expect((await catalog.initialize()).result).toMatchObject(initialized);
  expect(await commandAt(2)).toMatchObject({
    ...expiry,
    id: admitted?.id,
    pushIndex: 1,
  });
  expect(await commandAt(3)).toBeNull();
  expect(await readChainInputs<IRetirement>('retirement')).toEqual([
    retirement,
    retirement,
  ]);
  expect((await state()).initialization?.status).toBe('stopped');
  expect((await state()).producer).toBe(0);
  expect(
    await runInDurableObject(agentRepo(), (_, ctx) => ctx.storage.getAlarm()),
  ).toBeNull();
}, 20000);

it('waits for each covered Aggregate activation and recovers a committed import before activation', async () => {
  const catalog = systemRepo();
  await env.BUCKET.put('agent-test/manual-catalog-alarms', '');
  const deployedCatalog = fixture();
  const pending = async () => {
    const { result } = await catalog.getRepoTableRows({
      tableName: 'pendingAggregateAgentRetirements',
    });
    if (result._tag === 'Failure') {
      throw new Error(JSON.stringify(result.failure));
    }
    return result.success.rows;
  };
  expect((await source().awaitStartup()).result._tag).toBe('Success');
  expect((await agentRepo().initialize()).result).toEqual(ready);
  const second = {
    aggregateId: 'acc_uninstalled',
    aggregateName: ownerKey.aggregateName,
  } as const;

  const registered = await catalog.getRepoRegistrations({
    repoType: 'AggregateAgentRepo',
  });
  expect(registered.result).toMatchObject({
    _tag: 'Success',
    success: [
      {
        repoName: `aanr_${ownerKey.systemId}/agent-account/acc_agent/aggregate-expiry`,
      },
    ],
  });
  const newName = 'additional-expiry';
  Reflect.set(agents, newName, { ...aggregateExpiryV1, agentName: newName });
  const accepted = await fixture().acceptFixtureSystemSpec(
    makeSystemSpec({ system }),
  );
  expect(accepted.result).toMatchObject(success);
  expect((await catalog.initialize()).result._tag).toBe('Success');
  const old: IAdmission = {
    source: {
      systemId: ownerKey.systemId,
      ...address,
      agentName: expiry.agentName,
    },
    pushIndex: 1,
    command: { ...expiry },
  };
  const independent = {
    ...old,
    source: { ...old.source, agentName: newName },
    command: { ...old.command, agentName: newName },
  };
  expect(
    (await source().admitFromAggregateAgentNode(independent)).result._tag,
  ).toBe('Success');
  expect((await catalog.registerAggregate(second)).result._tag).toBe('Success');
  Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV2);
  const candidate = makeSystemSpec({ system });
  expect(
    (await deployedCatalog.acceptFixtureSystemSpec(candidate)).result._tag,
  ).toBe('Success');
  expect(await deployedCatalog.getRecoveryAlarm()).not.toBeNull();
  await evictDurableObject(agentRepo());
  expect(await pending()).toHaveLength(2);
  const pausedRetirement =
    chainControl + 'pause-retirement/' + ownerKey.aggregateId;
  await env.BUCKET.put(pausedRetirement, '');
  const hold = 'agent-test/enrollment';
  const paused = 'agent-test/offered';
  await env.BUCKET.put(hold, 'hold');
  const beforeActivation =
    chainControl + 'before-activation/' + ownerKey.aggregateId;
  await env.BUCKET.put(beforeActivation, '');
  const initialize = vi.spyOn(AggregateAgentRepo.prototype, 'initialize');
  // AggregateChain startup can also check the selection without an import attempt.
  const deploymentCalls = () =>
    initialize.mock.calls.filter(
      ([request]) => request?.importAttempt !== undefined,
    );
  const activations = async () => {
    const records = await env.BUCKET.list({
      prefix: chainControl + 'activation/',
    });
    return Promise.all(
      records.objects.map(async ({ key }) =>
        (await env.BUCKET.get(key))?.text(),
      ),
    );
  };
  let finished = false;
  const promotion = catalog
    .initialize()
    .then(
      reply => reply.result._tag === 'Failure',
      () => true,
    )
    .finally(() => {
      finished = true;
    });
  try {
    await expect.poll(() => env.BUCKET.head(paused)).not.toBeNull();
    await expect.poll(activations).toEqual([second.aggregateId]);
    expect(finished).toBe(false);
    const switched = source(second.aggregateId);
    expect(
      (
        await switched.admitFromAggregateAgentNode({
          source: { ...old.source, aggregateId: second.aggregateId },
          pushIndex: 1,
          command: {
            ...old.command,
            aggregateId: second.aggregateId,
            agentVersion: 2,
          },
        })
      ).result,
    ).toMatchObject({ success: { agentVersion: 2, acknowledgedPushIndex: 1 } });
    expect((await source().admitFromAggregateAgentNode(old)).result._tag).toBe(
      'Success',
    );
  } finally {
    await env.BUCKET.delete(hold);
  }
  expect(await promotion).toBe(true);
  expect(deploymentCalls()).toHaveLength(2);
  expect(await activations()).toEqual([second.aggregateId]);
  initialize.mockClear();
  expect((await source().admitFromAggregateAgentNode(old)).result._tag).toBe(
    'Success',
  );
  expect((await state()).occurrences).toEqual([]);
  expect(
    await runInDurableObject(agentRepo(), (_, ctx) => ctx.storage.getAlarm()),
  ).not.toBeNull();
  await evictDurableObject(agentRepo());
  await env.BUCKET.delete(beforeActivation);
  await expect.poll(ownerTip).toBe(2);
  expect((await state()).initialization?.status).toBe('activating');
  await env.BUCKET.put('agent-test/import', 'forbid');
  await env.BUCKET.put('agent-test/validate-v1', '');
  const validating = source().admitFromAggregateAgentNode({
    ...old,
    pushIndex: 2,
  });
  try {
    await expect
      .poll(async () => (await env.BUCKET.get('agent-test/validating'))?.json())
      .toMatchObject({ agentVersion: 1, pushIndex: 2 });
    await agentRepo().onAlarm();
  } finally {
    await env.BUCKET.delete('agent-test/validate-v1');
  }
  expect((await validating).result).toMatchObject(staleProducer);
  expect(await commandAt(3)).toBeNull();
  expect(
    (await source().admitFromAggregateAgentNode(old)).result,
  ).toMatchObject(staleProducer);
  expect((await catalog.initialize()).result).toMatchObject(initialized);
  expect(deploymentCalls()).toHaveLength(1);
  expect((await activations()).sort()).toEqual([
    ownerKey.aggregateId,
    second.aggregateId,
  ]);
  await env.BUCKET.delete('agent-test/import');
  expect(
    (
      await source().admitFromAggregateAgentNode({
        ...independent,
        pushIndex: 2,
      })
    ).result,
  ).toMatchObject({ _tag: 'Success', success: { acknowledgedPushIndex: 2 } });
  await deployedCatalog.onAlarm();
  await expect
    .poll(pending)
    .toMatchObject([{ aggregateId: ownerKey.aggregateId, agentVersion: 1 }]);
  const installation = async (aggregateId: string, agentName: string) => {
    const stub = agentRepo(aggregateId, agentName);
    return runInDurableObject(stub, ({ db, schema }) =>
      db.select().from(schema.initializationState).get(),
    );
  };
  for (const aggregateId of [ownerKey.aggregateId, second.aggregateId]) {
    expect(await installation(aggregateId, 'aggregate-expiry')).toMatchObject({
      status: 'ready',
      agentVersion: 2,
    });
  }
  const added = agentRepo(ownerKey.aggregateId, newName);
  const history = ownerHistory();
  const addedCursor = async () => {
    const { result }: IRpcEnvelope<IRepoTableData> =
      await history.getRepoTableRows({
        tableName: 'agentVersionChainFanoutSubscribers',
      });
    if (result._tag === 'Failure') {
      throw new Error(JSON.stringify(result.failure));
    }
    return result.success.rows.find(
      row => row.agentName === newName && row.agentVersion === 1,
    )?.acknowledgedAggregateIndex;
  };
  const addedRow = { ...reservation, reservationId: 'arv_added' };
  await source().executeDirectCommand({
    command: { ...change, payload: JSON.stringify(addedRow) },
  });
  await expect.poll(ownerTip).toBe(4);
  await history.onAlarm();
  await expect
    .poll(() => state(added), { timeout: 4000 })
    .toMatchObject({
      head: { aggregateIndex: 4 },
      occurrences: [{ resourceId: 'arv_added', dueAt: addedRow.expiresAt }],
    });
  await evictDurableObject(deployedCatalog);
  await env.BUCKET.delete(pausedRetirement);
  await deployedCatalog.onAlarm();
  await expect.poll(pending).toEqual([]);
  await expect.poll(addedCursor, { timeout: 3000 }).toBe(4);
  const payload = JSON.stringify({
    ...addedRow,
    action: 'update',
    expiresAt: now + 2000,
  });
  await source().executeDirectCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(5);
  await history.onAlarm();
  await expect.poll(addedCursor, { timeout: 3000 }).toBe(5);
  expect(await state(added)).toMatchObject({
    head: { aggregateIndex: 5 },
    occurrences: [{ resourceId: 'arv_added', dueAt: now + 2000 }],
  });
  const { result } = await history.enrollAgentFromImportedCheckpoint({
    agentName: 'aggregate-expiry',
    agentVersion: 1,
    checkpoint: {
      caughtUpThrough: 0,
      dispositionChainHash: genesisDispositionChainHash(),
    },
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'fanout-subscriber-unavailable' },
  });
  const third = 'acc_registered_later';
  const chain = source(third);
  expect((await chain.awaitStartup()).result._tag).toBe('Success');
  await chain.onAlarm();
  await expect
    .poll(() => installation(third, 'aggregate-expiry'))
    .toMatchObject({
      agentVersion: 2,
      status: 'ready',
    });
  await expect
    .poll(() => installation(third, newName))
    .toMatchObject({
      agentVersion: 1,
    });
}, 20000);
