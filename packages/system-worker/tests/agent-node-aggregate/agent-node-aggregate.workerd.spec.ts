import { AggregateAgentNodeRepo } from '@zerospin/agent-worker/AgentNodeRepos';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData, ISystemSpec } from '@zerospin/core/system/types';
import type { IRpcEnvelope } from '@zerospin/logger';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { aggregateAgentNodeRepoMigratableDORepoConfig as nodeConfig } from '../../src/AggregateAgentNodeRepo/aggregateAgentNodeRepoMigratableDORepoConfig.ts';
import { AggregateAgentVersionChain } from '../../src/AggregateAgentVersionChain/AggregateAgentVersionChain.ts';
import { aggregateAgentVersionChainNameUtils } from '../../src/AggregateAgentVersionChain/aggregateAgentVersionChainName.ts';
import { readAggregateAgentPage } from '../../src/AggregateAgentVersionChain/readAggregateAgentPage.ts';
import { AggregateAgentVersionRepo } from '../../src/AggregateAgentVersionRepo/AggregateAgentVersionRepo.ts';
import { aggregateAgentVersionRepoNameUtils } from '../../src/AggregateAgentVersionRepo/aggregateAgentVersionRepoName.ts';
import type { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { aggregateChainNameUtils } from '../../src/AggregateChain/aggregateChainName.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { EvaluatedAggregateCommandSchema } from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getAggregateVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import type { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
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
  kind: 'system',
  commandName: 'changeAggregateReservation',
  contractVersion: 1,
} as const;
const createPayload = JSON.stringify(reservation);
const expiry = {
  ...address,
  aggregateVersion: 1,
  kind: 'agent',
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
const staleProducer = {
  _tag: 'Failure',
  failure: { code: 'agent-node-producer-version-conflict' },
};
const systemRepo = () => env.SYSTEM_REPO.getByName('system');
const fixture = () => env.AGENT_TEST_SYSTEM_REPO.getByName('system');
const ownerHistory = () =>
  Effect.runPromise(getAggregateVersionChain({ key: ownerKey }));

const node = (
  aggregateId = ownerKey.aggregateId,
  agentName = 'aggregate-expiry',
) =>
  env.AGGREGATE_AGENT_NODE_REPO.getByName(
    Effect.runSync(
      nodeConfig.nameUtils.makeName({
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
const agentHistory = () =>
  env.AGGREGATE_AGENT_VERSION_CHAIN.getByName(
    Effect.runSync(aggregateAgentVersionChainNameUtils.makeName(agentKey())),
  );
const acknowledgedIndex = () =>
  runInDurableObject(
    agentHistory(),
    ({ db, schema }) =>
      db.select().from(schema.nodeDeliveryAcknowledgement).get()
        ?.acknowledgedIndex,
  );

function selectedPage(page: { afterIndex: number; maxIndex?: number }) {
  return runInDurableObject(agentHistory(), ({ db }) => {
    const { rows, lastIndex } = Effect.runSync(
      readAggregateAgentPage(db, page),
    );
    return { rows: rows.map(({ row }) => row), lastIndex };
  });
}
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

function projection(key = agentKey()) {
  return env.AGGREGATE_AGENT_VERSION_REPO.getByName(
    Effect.runSync(aggregateAgentVersionRepoNameUtils.makeName(key)),
  );
}

async function aggregateChainRows(tableName: string) {
  const { result }: IRpcEnvelope<IRepoTableData> =
    await source().getRepoTableRows({ tableName });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
  return result.success.rows;
}

async function ownerTip() {
  const chain = await ownerHistory();
  const { result } = await chain.getEvaluatedCommandPage({
    afterIndex: 0,
    maxIndex: 0,
  });
  return result._tag === 'Success' ? result.success.lastIndex : result.failure;
}

function pauseAgentPublication() {
  const append = AggregateAgentVersionChain.prototype.appendExposedCommands;
  const paused = Promise.withResolvers<void>();
  const publication = vi
    .spyOn(AggregateAgentVersionChain.prototype, 'appendExposedCommands')
    .mockImplementationOnce(
      async function (this: AggregateAgentVersionChain, input) {
        await paused.promise;
        return append.call(this, input);
      },
    );
  return {
    append: publication,
    release: paused.resolve,
    [Symbol.dispose]: paused.resolve,
  };
}

const readSnapshot = (repo = projection()) =>
  runInDurableObject(repo, instance => instance.getNodeSnapshot());
async function projectionIndex() {
  const { result } = await readSnapshot();
  return result._tag === 'Success'
    ? result.success.aggregateIndex
    : result.failure;
}

async function initialize(index: number) {
  await vi.waitUntil(async () => (await ownerTip()) === index);
  const { result } = await node().initialize();
  if (result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.failure));
  }

  await (await ownerHistory()).onAlarm();
  await vi.waitUntil(async () => (await projectionIndex()) === index, {
    timeout: 3000,
  });
  await agentHistory().onAlarm();
  await vi.waitUntil(async () => (await acknowledgedIndex()) === index);
}
async function state() {
  return runInDurableObject(node(), ({ db, schema }) => ({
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
    command: { ...change, payload: createPayload },
  };
  const first = (await chain.admitFromAggregateChain(recorded)).result;
  if (first._tag === 'Failure') throw new Error(first.failure.message);
  expect(first.success.destinationIndex).toBe(1);
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await initialize(1);

  const binding = {
    aggregateVersion: 2,
    sessionName: 'viewer',
    nodeId: 'node_ordering',
    actorName: 'viewer',
    actorVersion: 1,
    claims: { userId: 'one', aggregateId: ownerKey.aggregateId },
  };
  expect(
    (await chain.registerNode({ ...binding, create: true })).result,
  ).toEqual({ _tag: 'Success', success: true });
  const original = {
    ...address,
    ...binding,
    kind: 'actor' as const,
    commandName: 'receiveCommand',
    contractVersion: 1,
    payload: '{}',
    pushIndex: 1,
  };
  const fromNode = (
    await chain.admitFromAggregateNode({ commands: [original] })
  ).result;
  if (fromNode._tag === 'Failure') throw new Error(fromNode.failure.message);

  vi.mocked(Date.now).mockReturnValue(now + 1_000);
  await node().onAlarm();
  await expect.poll(() => commandAt(3)).toMatchObject({ kind: 'agent' });
  const direct = await chain.executeDirectSystemCommand({
    command: {
      ...change,
      aggregateVersion: 2,
      commandName: 'requestProbe',
      payload: JSON.stringify({ reservationId: 'rsv_provider' }),
    },
  });
  expect(direct.result).toMatchObject({ success: { result: success } });
  expect((await chain.admitFromAggregateChain(recorded)).result).toEqual(first);
  expect(
    (await chain.admitFromAggregateNode({ commands: [original] })).result,
  ).toEqual(fromNode);

  const rows = await Promise.all([1, 2, 3, 4, 5].map(commandAt));

  expect(
    rows.map(row => [row?.aggregateVersion, row?.kind, row?.commandName]),
  ).toEqual([
    [1, 'system', 'changeAggregateReservation'],
    [2, 'actor', 'receiveCommand'],
    [1, 'agent', 'expireScheduledReservation'],
    [2, 'system', 'requestProbe'],
    [2, 'system', 'recordAggregateProbe'],
  ]);
  const ids = rows.map(row => row?.id);
  for (const id of ids) expect(id).toMatch(commandId);
  expect(ids).toEqual([...new Set(ids)].sort());
  expect(first.success.id).toBe(ids[0]);
  expect(fromNode.success).toEqual([{ _tag: 'Admitted', id: ids[1] }]);
  expect(rows[4]).toMatchObject({
    externalOrigin: { parentCommandId: ids[3], operationIndex: 0 },
  });
  expect(await commandAt(6)).toBeNull();
}, 20_000);

it('installs the imported owner checkpoint and delivers only its evaluated suffix', async () => {
  // Hold Node-driven enrollment while this scenario steps the projection import one page at a time.
  vi.spyOn(
    AggregateAgentVersionRepo.prototype,
    'finishEnrollment',
  ).mockRejectedValue(new Error('projection enrollment held'));
  // Both retained owner releases must enroll before AggregateChain compacts its 64-command window.
  const secondOwner = await Effect.runPromise(
    getAggregateVersionRepo({ key: { ...ownerKey, aggregateVersion: 2 } }),
  );
  expect((await secondOwner.awaitStartup()).result._tag).toBe('Success');
  for (let i = 1; i <= 64; i++) {
    const payload = JSON.stringify({
      ...reservation,
      reservationId: `arv_${i}`,
    });
    await source().executeDirectSystemCommand({
      command: { ...change, payload },
    });
  }
  await expect.poll(ownerTip).toBe(64);
  await expect
    .poll(async () => {
      await source().onAlarm();
      return aggregateChainRows('commandProgress');
    })
    .toMatchObject([{ compactedThroughIndex: 64 }]);
  for (const action of ['create', 'delete']) {
    const payload = JSON.stringify({
      ...reservation,
      reservationId: 'arv_deleted',
      action,
    });
    await source().executeDirectSystemCommand({
      command: { ...change, payload },
    });
  }
  await expect.poll(ownerTip).toBe(66);
  const repo = projection();
  await repo.onAlarm();
  await expect
    .poll(() =>
      runInDurableObject(repo, ({ db, schema }) =>
        db.select().from(schema.branchImport).get(),
      ),
    )
    .toMatchObject({ lastIndex: 64, caughtUpThrough: null });
  expect((await readSnapshot(repo)).result).toMatchObject({
    failure: { code: 'agent-projection-initializing' },
  });
  await evictDurableObject(repo);
  const initializeCheckpoint =
    AggregateAgentVersionChain.prototype.initializeCheckpoint;
  const initialize = vi
    .spyOn(AggregateAgentVersionChain.prototype, 'initializeCheckpoint')
    .mockImplementationOnce(
      function (this: AggregateAgentVersionChain, checkpoint) {
        return initializeCheckpoint.call(this, {
          ...checkpoint,
          caughtUpThrough: -1,
        });
      },
    );
  await repo.onAlarm();
  await expect.poll(() => initialize.mock.calls.length).toBe(1);
  expect((await readSnapshot(repo)).result).toMatchObject({
    failure: { code: 'agent-projection-initializing' },
  });
  const initial = await runInDurableObject(repo, ({ db, schema }) =>
    db.select().from(schema.materializationHead).get(),
  );
  expect(initial?.aggregateIndex).toBe(66);
  const payload = JSON.stringify({
    ...reservation,
    action: 'update',
    expiresAt: now + 2000,
  });
  await source().executeDirectSystemCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(67);
  initialize.mockRestore();
  await evictDurableObject(repo);
  await repo.onAlarm();
  const history = agentHistory();
  await expect
    .poll(
      async () => (await history.getCheckpoint({ aggregateIndex: 66 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        aggregateIndex: 66,
        dispositionChainHash: initial?.dispositionChainHash,
      },
    });
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(67);
  const { result } = await readSnapshot(repo);
  if (result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.failure));
  }
  expect(result.success.aggregateIndex).toBe(67);
  expect(result.success.resources).toHaveLength(64);
  expect(result.success.resources).toContainEqual(
    expect.objectContaining({ id: 'arv_1', expiresAt: now + 2000 }),
  );
  expect(result.success.resources.some(row => row.id === 'arv_deleted')).toBe(
    false,
  );
  expect(
    (
      await runInDurableObject(history, repo =>
        repo.getRepoTableRows({ tableName: 'exposedCommands' }),
      )
    ).result,
  ).toMatchObject({ success: { rows: [{ aggregateIndex: 67 }] } });
}, 20000);

it('initializes existing rows, replaces keyed deadlines, and delivers under its own Agent identity', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  expect((await state()).occurrences).toMatchObject([
    { commandName: expiry.commandName, resourceId: 'arv_1', dueAt: now + 1000 },
  ]);
  const payload = JSON.stringify({
    ...reservation,
    action: 'update',
    expiresAt: now + 2000,
  });
  await source().executeDirectSystemCommand({
    command: { ...change, payload },
  });
  await initialize(2);
  expect((await state()).occurrences).toMatchObject([
    { commandName: expiry.commandName, resourceId: 'arv_1', dueAt: now + 2000 },
  ]);
  using publication = pauseAgentPublication();
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  await node().onAlarm();
  const [admitted] = await readChainInputs<IAdmission>('admission');
  if (!admitted) expect.fail('Expected the Agent delivery');
  expect(await state()).toMatchObject({
    occurrences: [],
    pending: [],
    producer: 1,
    head: { aggregateIndex: 2 },
  });
  publication.release();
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
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(3);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(3);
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
    await source().executeDirectSystemCommand({
      command: { ...change, payload },
    });
  }
  await initialize(2);

  // 2. The second expiry can run before the first evaluation reaches the Agent.
  using publication = pauseAgentPublication();
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await runInDurableObject(node(), instance => instance.onAlarm());
  expect(await state()).toMatchObject({
    occurrences: [],
    pending: [],
    head: { aggregateIndex: 2 },
    producer: 2,
  });

  // 3. The Agent applies both evaluations without rearming either expiry.
  await expect.poll(ownerTip).toBe(4);
  publication.release();
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(4);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(4);
  await node().onAlarm();
  expect(await state()).toMatchObject({
    occurrences: [],
    pending: [],
    producer: 2,
  });
  const owner = await ownerHistory();
  expect(
    (await owner.getEvaluatedCommandPage({ afterIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      rows: ['arv_1', 'arv_2'].map((resourceId, index) => ({
        commandName: 'expireScheduledReservation',
        payload: JSON.stringify({ resourceId, dueAt: reservation.expiresAt }),
        pushIndex: index + 1,
        outcome: { result: { _tag: 'Success' } },
      })),
      lastIndex: 4,
    },
  });
}, 20000);

it('preserves an Aggregate wake and frozen command across eviction', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  const payload = JSON.stringify({
    ...reservation,
    reservationId: 'arv_2',
    expiresAt: now + 2000,
  });
  await source().executeDirectSystemCommand({
    command: { ...change, payload },
  });
  await initialize(2);
  await env.BUCKET.put(chainControl + 'lose-admission-reply', '');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
  const [offered] = await readChainInputs<IAdmission>('admission');
  if (offered === undefined) {
    expect.fail('Expected the committed Agent delivery');
  }
  const installed = await state();
  expect(installed.pending[0]).not.toHaveProperty('id');
  expect(installed.pending).toMatchObject([{ pushIndex: offered.pushIndex }]);
  expect(installed.occurrences).toMatchObject([{ resourceId: 'arv_2' }]);
  await evictDurableObject(node());
  expect(await state()).toEqual(installed);
  // The Agent advances its view while the delivery still awaits its acknowledgement.
  await expect.poll(ownerTip).toBe(3);
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(3);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(3);
  await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
  expect(await state()).toMatchObject({
    head: { aggregateIndex: 3 },
    pending: installed.pending,
    occurrences: installed.occurrences,
  });
  await env.BUCKET.delete(chainControl + 'lose-admission-reply');
  const admissions = await chainInputRecords('admission');
  await env.BUCKET.delete(admissions.objects.map(({ key }) => key));
  await node().onAlarm();
  expect(await readChainInputs<IAdmission>('admission')).toEqual([offered]);
  expect((await state()).pending).toEqual([]);
  expect(await commandAt(3)).toMatchObject({
    id: expect.stringMatching(commandId),
    pushIndex: offered.pushIndex,
  });
  expect(await commandAt(4)).toBeNull();
}, 20000);

it('keeps frozen delivery for invalid acknowledgements and acknowledges compacted positions without appending', async () => {
  const secondOwner = await Effect.runPromise(
    getAggregateVersionRepo({ key: { ...ownerKey, aggregateVersion: 2 } }),
  );
  expect((await secondOwner.awaitStartup()).result._tag).toBe('Success');
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  using publication = pauseAgentPublication();
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const fault = 'aggregate-agent-test/admission-fault';
  const expected = { agentVersion: 1, acknowledgedPushIndex: 1 };
  for (const mode of ['wrong-version', 'short-checkpoint']) {
    await env.BUCKET.put(fault, mode);
    await expect(Promise.resolve(node().onAlarm())).rejects.toThrow(
      'command-delivery-checkpoint-invalid',
    );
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
    expect(
      await (await env.BUCKET.get('aggregate-agent-test/valid-reply'))?.json(),
    ).toEqual(expected);
  }
  const [submitted] = await readChainInputs<IAdmission>('admission');
  if (submitted === undefined) expect.fail('Missing original Agent submission');
  expect(submitted.command).not.toHaveProperty('id');
  await env.BUCKET.delete(fault);
  await expect.poll(ownerTip).toBe(2);
  await (await ownerHistory()).onAlarm();
  await expect
    .poll(async () => {
      await projection().onAlarm();
      return publication.append.mock.calls.length;
    })
    .toBeGreaterThan(0);
  // No wake is due. The Node drains the frozen delivery without consulting selected history.
  const fanout = vi.spyOn(
    AggregateAgentVersionChain.prototype,
    'nodeFanout',
    'get',
  );
  await node().onAlarm();
  expect(fanout).not.toHaveBeenCalled();
  expect(await state()).toMatchObject({
    head: { aggregateIndex: 1 },
    occurrences: [],
    pending: [],
    producer: 1,
  });
  expect(await acknowledgedIndex()).toBe(1);
  publication.release();
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(2);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(2);
  expect(await state()).toMatchObject({
    occurrences: [],
    pending: [],
    producer: 1,
  });
  const key = agentKey();
  const page = await selectedPage({ afterIndex: 1 });
  expect(page.rows).toMatchObject([
    { pushIndex: 1, aggregateIndex: 2, delta: { upserted: [], deleted: [] } },
  ]);
  expect((await state()).head?.dispositionChainHash).toBe(
    page.rows[0]?.dispositionChainHash,
  );
  {
    using receiver = await node().nodeFanoutSubscriber(key);
    expect((await receiver.receive(page)).result).toMatchObject(success);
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
it.each(otherOwners)(
  'refuses a different %s at the projection',
  async (_, change) => {
    await runInDurableObject(projection(), repo => {
      expect(() =>
        repo.agentVersionChainFanoutSubscriber({ ...ownerKey, ...change }),
      ).toThrow(sourceMismatch);
      expect(
        repo.db.select().from(repo.schema.exposedCommandOutbox).all(),
      ).toEqual([]);
    });
  },
);
it.each([
  ...otherOwners,
  ['Agent', { agentName: 'other' }],
  ['Agent version', { agentVersion: 2 }],
] as const)('refuses a different %s at Node delivery', async (_, change) => {
  await initialize(0);
  const before = await state();
  await runInDurableObject(node(), repo => {
    expect(() =>
      repo.nodeFanoutSubscriber({ ...agentKey(), ...change }),
    ).toThrow(sourceMismatch);
  });
  expect(await state()).toEqual(before);
});

const outcome = {
  result: { _tag: 'Success' as const, success: null },
  finalizedAt: new Date(now),
};
const decodeEvaluated = Schema.decodeUnknownSync(
  Schema.toType(EvaluatedAggregateCommandSchema),
);
it('keeps the replacement delivery frozen when the predecessor’s evaluation arrives twice', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV2);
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
  await env.BUCKET.put(chainControl + 'admission-fault', 'before');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await expect(Promise.resolve(node().onAlarm())).rejects.toThrow();
  const frozen = await state();
  expect(frozen.pending).toMatchObject([{ agentVersion: 2, pushIndex: 1 }]);
  expect(frozen.producer).toBe(1);
  if (frozen.head === undefined) {
    expect.fail('Missing replacement materialization head');
  }
  const aggregateIndex = frozen.head.aggregateIndex + 1;
  const id = 'cmd_agent-account_01925cc0-0000-7000-8000-000000000001';
  const dispositionChainHash = advanceDispositionChainHash({
    previousDispositionChainHash: frozen.head.dispositionChainHash,
    aggregateIndex,
    commandId: id,
    outcome,
  });
  // V1 and V2 both used pushIndex 1. Only the V2 admission reply can clear this delivery.
  const command = decodeEvaluated({
    ...expiry,
    id,
    pushIndex: 1,
    aggregateIndex,
    outcome,
    dispositionChainHash,
    operations: [],
  });
  const repo = projection();
  using replay = await repo.agentVersionChainFanoutSubscriber(ownerKey);
  const page = { rows: [command], lastIndex: aggregateIndex };
  expect((await replay.receive(page)).result).toMatchObject(success);
  await repo.onAlarm();
  await expect
    .poll(
      async () =>
        (await agentHistory().getCheckpoint({ aggregateIndex })).result._tag,
    )
    .toBe('Success');
  const selected = await selectedPage({
    afterIndex: frozen.head.aggregateIndex,
  });
  expect(selected.rows).toMatchObject([{ id, aggregateIndex }]);
  expect(selected.rows[0]).not.toHaveProperty('pushIndex');
  using receiver = await node().nodeFanoutSubscriber(agentKey());
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await receiver.receive(selected)).result).toMatchObject(success);
    expect(await state()).toMatchObject({
      head: { aggregateIndex, dispositionChainHash },
      producer: frozen.producer,
      occurrences: [],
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
    const origin = origins[offset];
    return decodeEvaluated({
      ...(origin
        ? { ...origin, pushIndex: 1 }
        : { ...change, payload: createPayload }),
      id,
      aggregateIndex,
      outcome,
      dispositionChainHash,
      operations: [],
    });
  });
  const append = AggregateAgentVersionChain.prototype.appendExposedCommands;
  const publication = vi
    .spyOn(AggregateAgentVersionChain.prototype, 'appendExposedCommands')
    .mockImplementation(function (this: AggregateAgentVersionChain, input) {
      return append.call(this, {
        ...input,
        sourceKey: { ...input.sourceKey, aggregateVersion: 2 },
      });
    });
  const sourceHistory = await ownerHistory();
  const firstPage = { rows: rows.slice(0, 64), lastIndex: 64 };
  const finalPage = { rows: rows.slice(64), lastIndex: 65 };
  const progress = () =>
    runInDurableObject(repo, ({ db, schema }) => ({
      head: db.select().from(schema.materializationHead).get()?.aggregateIndex,
      pending: db.select().from(schema.exposedCommandOutbox).all().length,
    }));
  {
    using subscriber = await repo.agentVersionChainFanoutSubscriber(ownerKey);
    const before = await progress();
    expect(
      (await subscriber.receive({ rows, lastIndex: 65 })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'projection-publication-batch-too-large' },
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
      failure: { code: 'projection-publication-backlog-full' },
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
    .toMatchObject({ result: { success: { aggregateIndex: 65 } } });
  expect(await progress()).toEqual({ head: 65, pending: 0 });
  const retained = [
    ...(await selectedPage({ afterIndex: 0 })).rows,
    ...(await selectedPage({ afterIndex: 64 })).rows,
  ];
  expect(retained).toMatchObject(
    rows.map(({ id, aggregateIndex }) => ({ id, aggregateIndex })),
  );
  expect(retained[0]).toMatchObject({ pushIndex: 1 });
  for (const command of retained.slice(1)) {
    expect(command).not.toHaveProperty('pushIndex');
  }
}, 20000);

// 1. Lose the subscription reply. 2. Push before readiness. 3. Resume and evict.
it('resumes subscription at the committed snapshot and applies an overdue cancellation before the first alarm', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV2);
  const catalog = systemRepo();
  const accepted = await fixture().acceptFixtureSystemSpec(
    makeSystemSpec({ system }),
  );
  expect(accepted.result).toMatchObject(success);
  await evictDurableObject(node());
  // 1. The overdue snapshot commits while version 1 still owns admission.
  let loseReply = true;
  const attempts: number[] = [];
  await runInDurableObject(agentHistory(), ({ nodeFanout }) => {
    const subscribe = nodeFanout.subscribe.bind(nodeFanout);
    const methods: typeof nodeFanout = Object.getPrototypeOf(nodeFanout);
    vi.spyOn(methods, 'subscribe').mockImplementation(async input => {
      attempts.push(input.currentIndex);
      const result = await subscribe(input);
      if (loseReply) throw new Error('Lost subscription reply');
      return result;
    });
  });
  await expect(Promise.resolve(catalog.initialize())).rejects.toThrow(
    'Lost subscription reply',
  );
  expect(await state()).toMatchObject({
    initialization: { status: 'initializing' },
    head: { aggregateIndex: 1 },
    occurrences: [{ resourceId: 'arv_1', dueAt: now + 1000 }],
    producer: 0,
  });
  expect(await aggregateChainRows('agentNodeProducers')).toMatchObject([
    { agentVersion: 1 },
  ]);
  expect(await acknowledgedIndex()).toBe(1);

  // 2. Early delivery leaves both cursors at the snapshot.
  const payload = JSON.stringify({ ...reservation, action: 'delete' });
  await source().executeDirectSystemCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(2);
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(2);
  const delivery = vi.spyOn(
    AggregateAgentNodeRepo.prototype,
    'nodeFanoutSubscriber',
  );
  await agentHistory().onAlarm();
  await expect.poll(() => delivery.mock.calls.length).toBeGreaterThan(0);
  expect(await acknowledgedIndex()).toBe(1);
  expect((await state()).head?.aggregateIndex).toBe(1);
  await evictDurableObject(node());
  vi.mocked(Date.now).mockReturnValue(now + 3000);
  // 3. Redelivery cancels the wake before the first ready alarm.
  const failedSubscriptions = attempts.length;
  loseReply = false;
  const snapshot = vi.spyOn(
    AggregateAgentVersionRepo.prototype,
    'getNodeSnapshot',
  );
  expect((await catalog.initialize()).result).toEqual(initialized);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(2);
  expect(await state()).toMatchObject({
    initialization: { status: 'ready' },
    head: { aggregateIndex: 2 },
    occurrences: [],
    producer: 0,
  });
  await evictDurableObject(node());
  await node().onAlarm();
  expect(await readChainInputs<IAdmission>('admission')).toEqual([]);
  expect(await state()).toMatchObject({
    occurrences: [],
    pending: [],
    producer: 0,
  });
  expect(snapshot).not.toHaveBeenCalled();
  expect(attempts).toHaveLength(failedSubscriptions + 1);
  expect(new Set(attempts)).toEqual(new Set([1]));
}, 20000);

// 1. Hold cancellation. 2. Run expiry. 3. Check execution and resume delivery.
it('admits the local expiry during publication lag and refuses it after cancellation', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  // 1. The owner has published the deletion but the Agent append waits.
  using publication = pauseAgentPublication();
  const payload = JSON.stringify({ ...reservation, action: 'delete' });
  await source().executeDirectSystemCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(2);
  await (await ownerHistory()).onAlarm();
  await expect
    .poll(async () => {
      await projection().onAlarm();
      return publication.append.mock.calls.length;
    })
    .toBeGreaterThan(0);
  // 2. The local schedule still contains the expiry.
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await node().onAlarm();
  expect(await state()).toMatchObject({
    head: { aggregateIndex: 1 },
    occurrences: [],
    producer: 1,
    pending: [],
  });
  // 3. The contract refuses the stale attempt without a mutation.
  await expect.poll(ownerTip).toBe(3);
  const owner = await ownerHistory();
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
            result: {
              _tag: 'Failure',
              failure: { code: 'reservation-not-selected' },
            },
          },
          operations: [],
        },
      ],
      lastIndex: 3,
    },
  });
  expect(await readChainInputs<IAdmission>('admission')).toHaveLength(1);
  publication.release();
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(3);
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(3);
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
    await source().executeDirectSystemCommand({
      command: { ...change, payload: createPayload },
    });
    await expect.poll(ownerTip).toBe(1);
    aggregateExpiryScheduleState.fail = true;
    await source().onAlarm();
    await expect
      .poll(async () => (await state()).initialization?.status)
      .toBe('initializationFailed');
    aggregateExpiryScheduleState.fail = false;
    await evictDurableObject(node());
    await node().onAlarm();
    expect((await state()).initialization?.status).toBe('initializationFailed');
    if (retry === 'explicit initialization') {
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
    await expect.poll(state).toMatchObject({
      initialization: { status: 'ready', agentVersion: 1 },
      occurrences: [{ resourceId: 'arv_1', dueAt: now + 1000 }],
    });
  },
  20000,
);

it('retries Aggregate retirement after the Chain commits and the reply is lost', async () => {
  await source().executeDirectSystemCommand({
    command: { ...change, payload: createPayload },
  });
  await initialize(1);
  await env.BUCKET.put(chainControl + 'lose-retirement-reply', '');
  Reflect.deleteProperty(agents, 'aggregate-expiry');
  const accepted = await fixture().acceptFixtureSystemSpec(
    makeSystemSpec({ system }),
  );
  expect(accepted.result).toMatchObject(success);
  const catalog = systemRepo();
  const interrupted = await catalog.initialize().then(
    reply => reply.result._tag === 'Failure',
    () => true,
  );
  expect(interrupted).toBe(true);
  expect((await catalog.initialize()).result).toMatchObject(initialized);
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await node().onAlarm();
  expect(await readChainInputs<IAdmission>('admission')).toEqual([]);
  const retirement = { agentName: 'aggregate-expiry', agentVersion: 1 };
  expect(await readChainInputs<IRetirement>('retirement')).toEqual([
    retirement,
    retirement,
  ]);
  expect((await state()).initialization?.status).toBe('stopped');
  expect((await state()).producer).toBe(0);
  expect(
    await runInDurableObject(node(), (_, ctx) => ctx.storage.getAlarm()),
  ).toBeNull();
}, 20000);

it('waits for each covered Aggregate activation and recovers a committed snapshot before activation', async () => {
  const catalog = systemRepo();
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
  await initialize(0);
  const second = {
    aggregateId: 'acc_uninstalled',
    aggregateName: ownerKey.aggregateName,
  } as const;

  const registered = await catalog.getRepoRegistrations({
    repoType: 'AggregateAgentNodeRepo',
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
  await evictDurableObject(node());
  expect(await pending()).toHaveLength(2);
  const pausedRetirement =
    chainControl + 'pause-retirement/' + ownerKey.aggregateId;
  await env.BUCKET.put(pausedRetirement, '');
  const capture = AggregateAgentVersionRepo.prototype.getNodeSnapshot;
  // The requesting test and the paused Durable Object have separate I/O contexts.
  const hold = chainControl + 'hold-snapshot';
  const paused = chainControl + 'snapshot-paused';
  await env.BUCKET.put(hold, '');
  const beforeActivation =
    chainControl + 'before-activation/' + ownerKey.aggregateId;

  await env.BUCKET.put(beforeActivation, '');
  const snapshot = vi
    .spyOn(AggregateAgentVersionRepo.prototype, 'getNodeSnapshot')
    .mockImplementation(async function (this: AggregateAgentVersionRepo) {
      if (
        this.key.aggregateId === ownerKey.aggregateId &&
        this.key.agentVersion === 2
      ) {
        await env.BUCKET.put(paused, '');
        while (await env.BUCKET.head(hold)) {
          await new Promise(resolve => setTimeout(resolve, 20));
        }
      }
      return capture.call(this);
    });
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
    await expect
      .poll(pending)
      .toMatchObject([
        { aggregateId: ownerKey.aggregateId, admissionRetired: false },
      ]);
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
  snapshot.mockRestore();
  expect((await source().admitFromAggregateAgentNode(old)).result._tag).toBe(
    'Success',
  );
  expect((await state()).occurrences).toEqual([]);
  expect(
    await runInDurableObject(node(), (_, ctx) => ctx.storage.getAlarm()),
  ).not.toBeNull();
  await evictDurableObject(node());
  await env.BUCKET.delete(beforeActivation);
  await expect.poll(ownerTip).toBe(2);
  await (await ownerHistory()).onAlarm();
  await expect.poll(projectionIndex, { timeout: 3000 }).toBe(2);
  const recapture = vi.spyOn(
    AggregateAgentVersionRepo.prototype,
    'getNodeSnapshot',
  );
  await node().onAlarm();
  expect(
    (await source().admitFromAggregateAgentNode(old)).result,
  ).toMatchObject(staleProducer);
  expect((await catalog.initialize()).result).toMatchObject(initialized);
  expect(recapture).not.toHaveBeenCalled();
  recapture.mockRestore();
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
    .toMatchObject([
      { aggregateId: ownerKey.aggregateId, admissionRetired: true },
    ]);
  const installation = async (aggregateId: string, agentName: string) => {
    const stub = node(aggregateId, agentName);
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
  const added = projection(agentKey(newName, 1));
  const history = await ownerHistory();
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
  await source().executeDirectSystemCommand({
    command: { ...change, payload: JSON.stringify(addedRow) },
  });
  await expect.poll(ownerTip).toBe(4);
  await history.onAlarm();
  await expect
    .poll(async () => (await readSnapshot(added)).result, { timeout: 3_000 })
    .toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex: 4, resources: [{ id: 'arv_added' }] },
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
  await source().executeDirectSystemCommand({
    command: { ...change, payload },
  });
  await expect.poll(ownerTip).toBe(5);
  await history.onAlarm();
  await expect.poll(addedCursor, { timeout: 3000 }).toBe(5);
  expect((await readSnapshot(added)).result).toMatchObject({
    _tag: 'Success',
    success: {
      aggregateIndex: 5,
      resources: [{ id: 'arv_added', expiresAt: now + 2000 }],
    },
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
