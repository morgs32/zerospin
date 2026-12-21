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

import { AggregateAgentVersionChain } from '../../src/AggregateAgentVersionChain/AggregateAgentVersionChain.ts';
import { aggregateAgentVersionChainNameUtils } from '../../src/AggregateAgentVersionChain/aggregateAgentVersionChainName.ts';
import { readAggregateAgentPage } from '../../src/AggregateAgentVersionChain/readAggregateAgentPage.ts';
import { AggregateAgentVersionRepo } from '../../src/AggregateAgentVersionRepo/AggregateAgentVersionRepo.ts';
import { aggregateAgentVersionRepoNameUtils } from '../../src/AggregateAgentVersionRepo/aggregateAgentVersionRepoName.ts';
import type { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { EvaluatedAggregateCommandSchema } from '../../src/AggregateVersionChain/evaluatedAggregateCommand.ts';
import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { getAggregateVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import type { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';

import {
  aggregateExpirySelectorState,
  resetAggregateExpirySelectorState,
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
const ownerKey = {
  systemId: getInstanceSystemId(),
  aggregateName: 'agent-account',
  aggregateId: 'acc_agent',
  aggregateVersion: 1,
};
const agents = system.aggregates['agent-account'].agents;
const now = Date.UTC(2030, 0, 1);
const node = () =>
  env.AGGREGATE_AGENT_NODE_REPO.getByName(
    `aanr_${getInstanceSystemId()}/agent-account/acc_agent/aggregate-expiry`,
  );
const source = () =>
  env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_agent/agent-account`,
  );
const agentKey = (
  agentName = 'aggregate-expiry',
  agentVersion = agents['aggregate-expiry'].agentVersion,
) => ({ ...ownerKey, agentName, agentVersion });
const agentHistory = () =>
  env.AGGREGATE_AGENT_VERSION_CHAIN.getByName(
    Effect.runSync(aggregateAgentVersionChainNameUtils.makeName(agentKey())),
  );
async function acknowledgedIndex() {
  const { result }: IRpcEnvelope<IRepoTableData> =
    await agentHistory().getRepoTableRows({
      tableName: 'nodeDeliveryAcknowledgement',
    });
  if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
  return result.success.rows[0]?.acknowledgedIndex;
}

function selectedPage(page: { afterIndex: number; maxIndex?: number }) {
  return runInDurableObject(agentHistory(), ({ db }) => {
    const { rows, lastIndex } = Effect.runSync(
      readAggregateAgentPage(db, page),
    );
    return { rows: rows.map(({ row }) => row), lastIndex };
  });
}
let position = 0;
beforeEach(async () => {
  await reset();
  resetAggregateExpirySelectorState();
  position = 0;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  expect(
    (
      await env.AGENT_TEST_SYSTEM_REPO.getByName(
        'system',
      ).acceptFixtureSystemSpec(makeSystemSpec({ system }))
    ).result,
  ).toMatchObject({ _tag: 'Success' });
});
afterEach(async () => {
  vi.restoreAllMocks();
  resetAggregateExpirySelectorState();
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

async function waitForOwnerPublication(destinationIndex: number) {
  const chain = await Effect.runPromise(
    getAggregateVersionChain({ key: ownerKey }),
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

async function pauseAgentPublication() {
  const owner = await Effect.runPromise(
    getAggregateVersionChain({ key: ownerKey }),
  );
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
    async waitForAppend() {
      await owner.onAlarm();
      await expect
        .poll(async () => {
          await projection().onAlarm();
          return publication.mock.calls.length;
        })
        .toBeGreaterThan(0);
    },
    release: paused.resolve,
    [Symbol.dispose]: paused.resolve,
  };
}

async function publishAgentChanges() {
  const repo = projection();
  const owner = await Effect.runPromise(
    getAggregateVersionChain({ key: ownerKey }),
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
      success: { aggregateIndex: result.success.lastIndex },
    });
  return result.success.lastIndex;
}

async function deliverAgentChanges() {
  const index = await publishAgentChanges();
  await agentHistory().onAlarm();
  await expect.poll(acknowledgedIndex).toBe(index);
}

async function initialize() {
  const result = await node().initialize();
  if (result.result._tag === 'Failure') {
    throw new Error(result.result.failure.message);
  }
  await deliverAgentChanges();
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
    producer:
      db.select().from(schema.producerPosition).get()?.lastPushIndex ?? 0,
  }));
}
async function invoke(
  commandName: string,
  payload: Record<string, string | number>,
) {
  const index = ++position;
  const admitted = await source().admitFromAggregateChain({
    source: {
      systemId: getInstanceSystemId(),
      aggregateName: 'agent-account',
      aggregateId: 'acc_agent',
    },
    position: { sourceIndex: index, operationIndex: 0 },
    command: {
      commandName,
      contractVersion: 1,
      payload: JSON.stringify(payload),
      aggregateName: 'agent-account',
      aggregateVersion: 1,
      aggregateId: 'acc_agent',
      kind: 'system',
    },
  });
  if (admitted.result._tag === 'Failure') {
    throw new Error(JSON.stringify(admitted.result.failure));
  }
  const owner = await Effect.runPromise(
    getAggregateVersionRepo({ key: ownerKey }),
  );
  expect(
    (
      await owner.awaitEvaluatedCommand({
        aggregateIndex: admitted.result.success.destinationIndex,
      })
    ).result._tag,
  ).toBe('Success');
  await waitForOwnerPublication(admitted.result.success.destinationIndex);
}
async function change(id: string, expiresAt: number, action = 'create') {
  await invoke('changeAggregateReservation', {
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

it('orders recorded, Node, Agent, direct and external admissions across both Aggregate releases', async () => {
  const chain = source();
  const address = {
    aggregateName: ownerKey.aggregateName,
    aggregateId: ownerKey.aggregateId,
  };
  const recorded = {
    source: { ...address, systemId: ownerKey.systemId },
    position: { sourceIndex: 1, operationIndex: 0 },
    command: {
      ...address,
      aggregateVersion: 1,
      kind: 'system' as const,
      commandName: 'changeAggregateReservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'arv_wake',
        expiresAt: now + 1_000,
        action: 'create',
      }),
    },
  };
  const first = (await chain.admitFromAggregateChain(recorded)).result;
  if (first._tag === 'Failure') throw new Error(first.failure.message);
  expect(first.success.destinationIndex).toBe(1);
  expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
  await initialize();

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
  expect(await alarm()).toBe(true);
  await expect
    .poll(
      async () =>
        (await chain.getAggregateCommand({ aggregateIndex: 3 })).result,
    )
    .toMatchObject({ success: { kind: 'agent' } });
  expect(
    (
      await chain.executeDirectSystemCommand({
        command: {
          ...address,
          aggregateVersion: 2,
          kind: 'system',
          commandName: 'requestProbe',
          contractVersion: 1,
          payload: JSON.stringify({ reservationId: 'rsv_provider' }),
        },
      })
    ).result,
  ).toMatchObject({ success: { result: { _tag: 'Success' } } });
  expect((await chain.admitFromAggregateChain(recorded)).result).toEqual(first);
  expect(
    (await chain.admitFromAggregateNode({ commands: [original] })).result,
  ).toEqual(fromNode);

  const rows = [];
  for (const aggregateIndex of [1, 2, 3, 4, 5]) {
    const { result } = await chain.getAggregateCommand({ aggregateIndex });
    if (result._tag === 'Failure' || result.success === null) {
      expect.fail('Missing admitted command at ' + aggregateIndex);
    }
    rows.push(result.success);
  }
  expect(
    rows.map(row => [row.aggregateVersion, row.kind, row.commandName]),
  ).toEqual([
    [1, 'system', 'changeAggregateReservation'],
    [2, 'actor', 'receiveCommand'],
    [1, 'agent', 'expireAggregateReservation'],
    [2, 'system', 'requestProbe'],
    [2, 'system', 'recordAggregateProbe'],
  ]);
  const ids = rows.map(row => row.id);
  for (const id of ids) {
    expect(id).toMatch(
      /^cmd_agent-account_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  }
  expect(ids).toEqual([...new Set(ids)].sort());
  expect(first.success.id).toBe(ids[0]);
  expect(fromNode.success).toEqual([{ _tag: 'Admitted', id: ids[1] }]);
  expect(rows[4]).toMatchObject({
    externalOrigin: { parentCommandId: ids[3], operationIndex: 0 },
  });
  expect(
    (await chain.getAggregateCommand({ aggregateIndex: 6 })).result,
  ).toEqual({ _tag: 'Success', success: null });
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
  for (let i = 1; i <= 64; i++) await change(`arv_${i}`, now + 1000);
  await expect
    .poll(async () => {
      await source().onAlarm();
      return aggregateChainRows('commandProgress');
    })
    .toMatchObject([{ compactedThroughIndex: 64 }]);
  await change('arv_deleted', now + 1000);
  await change('arv_deleted', now + 1000, 'delete');
  const repo = projection();
  await repo.onAlarm();
  await expect
    .poll(() =>
      runInDurableObject(repo, ({ db, schema }) =>
        db.select().from(schema.branchImport).get(),
      ),
    )
    .toMatchObject({ lastIndex: 64, caughtUpThrough: null });
  expect(
    (await runInDurableObject(repo, instance => instance.getNodeSnapshot()))
      .result._tag,
  ).toBe('Failure');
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
  expect(
    (await runInDurableObject(repo, instance => instance.getNodeSnapshot()))
      .result._tag,
  ).toBe('Failure');
  const initial = await runInDurableObject(repo, ({ db, schema }) =>
    db.select().from(schema.materializationHead).get(),
  );
  expect(initial?.aggregateIndex).toBe(66);
  await change('arv_1', now + 2000, 'update');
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
  await publishAgentChanges();
  const { result } = await runInDurableObject(repo, instance =>
    instance.getNodeSnapshot(),
  );
  if (result._tag === 'Failure') throw new Error(result.failure.message);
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
      await runInDurableObject(history, instance =>
        instance.getRepoTableRows({ tableName: 'exposedCommands' }),
      )
    ).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { rows: [expect.objectContaining({ aggregateIndex: 67 })] },
  });
}, 20000);

it('initializes existing rows, replaces keyed deadlines, and stages under its own Agent identity', async () => {
  await change('arv_1', now + 1000);
  expect((await initialize()).result).toMatchObject({ _tag: 'Success' });
  expect((await state()).wakes.map(wake => [wake.resourceId, wake.at])).toEqual(
    [['arv_1', now + 1000]],
  );
  await change('arv_1', now + 2000, 'update');
  expect((await initialize()).result).toMatchObject({ _tag: 'Success' });
  expect((await state()).wakes.map(wake => [wake.resourceId, wake.at])).toEqual(
    [['arv_1', now + 2000]],
  );
  const append = AggregateAgentVersionChain.prototype.appendExposedCommands;
  const publication = vi
    .spyOn(AggregateAgentVersionChain.prototype, 'appendExposedCommands')
    .mockImplementation(function (this: AggregateAgentVersionChain, input) {
      return input.commands.some(
        command => command.commandName === 'expireAggregateReservation',
      )
        ? Promise.reject(new Error('pause selected history'))
        : append.call(this, input);
    });
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  expect(await alarm()).toBe(true);
  expect((await state()).wakes).toEqual([]);
  expect((await state()).producer).toBe(1);
  const [admitted] = await readChainInputs<IAdmission>('admission');
  if (admitted === undefined) expect.fail('Expected the Agent delivery');
  expect((await state()).pending).toEqual([]);
  expect((await state()).predictions).toMatchObject([
    { pushIndex: admitted.pushIndex },
  ]);
  publication.mockRestore();
  expect(
    (await source().admitFromAggregateAgentNode(admitted)).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { agentVersion: 1, acknowledgedPushIndex: 1 },
  });
  expect(admitted.command).not.toHaveProperty('id');
  expect(admitted.command).toMatchObject({
    kind: 'agent',
    agentName: 'aggregate-expiry',
    agentVersion: 1,
    aggregateVersion: 1,
    commandName: 'expireAggregateReservation',
  });
  // The second owner release also implements this contract. This Agent belongs to version one.
  expect(
    (
      await source().admitFromAggregateAgentNode({
        ...admitted,
        pushIndex: 2,
        command: {
          ...admitted.command,
          aggregateVersion: 2,
        },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'command-admission-grant-invalid' },
  });
  await deliverAgentChanges();
  expect((await state()).predictions).toEqual([]);
  expect((await state()).producer).toBe(1);
  const producer = {
    agentName: admitted.command.agentName,
    agentVersion: admitted.command.agentVersion,
  };
  expect((await source().retireAgentVersion(producer)).result._tag).toBe(
    'Success',
  );
  expect(
    (await source().admitFromAggregateAgentNode(admitted)).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'agent-node-producer-version-conflict' },
  });
  expect((await source().activateAgentVersion(producer)).result._tag).toBe(
    'Failure',
  );
}, 20000);

// 1. Align the deadlines. 2. Hold selected history during one alarm. 3. Settle both expiries.
it('stages both expiries in one alarm while selected history is pending', async () => {
  // 1. Give both reservations the same deadline.
  await change('arv_1', now + 1000);
  await change('arv_2', now + 1000);
  await initialize();

  // 2. The second wake must run with the first prediction still pending.
  using publication = await pauseAgentPublication();
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await runInDurableObject(node(), instance => instance.onAlarm());
  expect(await state()).toMatchObject({
    wakes: [],
    pending: [],
    predictions: [{ pushIndex: 1 }, { pushIndex: 2 }],
    producer: 2,
  });

  // 3. Each expiry executes once and selected history retires both predictions.
  await waitForOwnerPublication(4);
  publication.release();
  await deliverAgentChanges();
  expect(await alarm()).toBe(true);
  expect(await state()).toMatchObject({ predictions: [], producer: 2 });
  const owner = await Effect.runPromise(
    getAggregateVersionChain({ key: ownerKey }),
  );
  expect(
    (await owner.getEvaluatedCommandPage({ afterIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      rows: ['arv_1', 'arv_2'].map((reservationId, index) => ({
        commandName: 'expireAggregateReservation',
        payload: JSON.stringify({ reservationId }),
        pushIndex: index + 1,
        outcome: { result: { _tag: 'Success' } },
      })),
      lastIndex: 4,
    },
  });
}, 20000);

it('preserves an Aggregate wake and frozen command across eviction', async () => {
  await change('arv_1', now + 1000);
  await change('arv_2', now + 2000);
  await initialize();
  await env.BUCKET.put(chainControl + 'lose-admission-reply', '');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(false);
  const [offered] = await readChainInputs<IAdmission>('admission');
  if (offered === undefined) {
    expect.fail('Expected the committed Agent delivery');
  }
  const installed = await state();
  expect(installed.pending[0]).not.toHaveProperty('id');
  expect(installed.pending).toMatchObject([{ pushIndex: offered.pushIndex }]);
  expect(installed.wakes).toMatchObject([{ resourceId: 'arv_2' }]);
  await evictDurableObject(node());
  expect(await state()).toEqual(installed);
  // The selected delta settles the prediction while the delivery still awaits its acknowledgement.
  await waitForOwnerPublication(3);
  await deliverAgentChanges();
  expect(await alarm()).toBe(false);
  expect((await state()).predictions).toEqual([]);
  expect((await state()).pending).toEqual(installed.pending);
  await env.BUCKET.delete(chainControl + 'lose-admission-reply');
  const admissions = await chainInputRecords('admission');
  await env.BUCKET.delete(admissions.objects.map(({ key }) => key));
  expect(await alarm()).toBe(true);
  expect(await readChainInputs<IAdmission>('admission')).toEqual([offered]);
  expect((await state()).pending).toEqual([]);
  expect(
    (await source().getAggregateCommand({ aggregateIndex: 3 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      id: expect.stringMatching(/^cmd_agent-account_[0-9a-f]{8}-[0-9a-f]{4}-7/),
      pushIndex: offered.pushIndex,
    },
  });
  expect(
    (await source().getAggregateCommand({ aggregateIndex: 4 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: null,
  });
}, 20000);

it('keeps frozen delivery for invalid acknowledgements and acknowledges compacted positions without appending', async () => {
  const secondOwner = await Effect.runPromise(
    getAggregateVersionRepo({ key: { ...ownerKey, aggregateVersion: 2 } }),
  );
  expect((await secondOwner.awaitStartup()).result._tag).toBe('Success');
  await change('arv_1', now + 1000);
  await initialize();
  using publication = await pauseAgentPublication();
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  const fault = 'aggregate-agent-test/admission-fault';
  const expected = { agentVersion: 1, acknowledgedPushIndex: 1 };
  for (const mode of ['wrong-version', 'short-checkpoint']) {
    await env.BUCKET.put(fault, mode);
    expect(await alarm()).toBe(false);
    const frozen = await state();
    expect(frozen.pending).toMatchObject([{ pushIndex: 1, agentVersion: 1 }]);
    expect(frozen.predictions).toMatchObject([{ pushIndex: 1 }]);
    expect(frozen.predictions[0]).not.toHaveProperty('id');
    expect(
      await (await env.BUCKET.get('aggregate-agent-test/valid-reply'))?.json(),
    ).toEqual(expected);
  }
  const [submitted] = await readChainInputs<IAdmission>('admission');
  if (submitted === undefined) expect.fail('Missing original Agent submission');
  expect(submitted.command).not.toHaveProperty('id');
  await env.BUCKET.delete(fault);
  await waitForOwnerPublication(2);
  await publication.waitForAppend();
  // No wake is due. The Node drains the frozen delivery without consulting selected history.
  const fanout = vi.spyOn(
    AggregateAgentVersionChain.prototype,
    'nodeFanout',
    'get',
  );
  expect(await alarm()).toBe(true);
  expect(fanout).not.toHaveBeenCalled();
  expect(await state()).toMatchObject({
    head: { aggregateIndex: 1 },
    wakes: [],
    pending: [],
    predictions: [{ pushIndex: 1 }],
  });
  expect(await acknowledgedIndex()).toBe(1);
  publication.release();
  await deliverAgentChanges();
  expect((await state()).predictions).toEqual([]);
  const key = agentKey();
  const page = await selectedPage({ afterIndex: 1 });
  expect(page.rows).toMatchObject([
    { pushIndex: 1, aggregateIndex: 2, delta: { upserted: [], deleted: [] } },
  ]);
  expect((await state()).head?.dispositionChainHash).toBe(
    page.rows[0]?.dispositionChainHash,
  );
  const receiver = await node().nodeFanoutSubscriber(key);
  try {
    expect((await receiver.receive(page)).result._tag).toBe('Success');
  } finally {
    receiver[Symbol.dispose]();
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
  expect(
    (await source().getAggregateCommand({ aggregateIndex: 3 })).result,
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
      (await source().admitFromAggregateAgentNode({ ...submitted, pushIndex }))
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
  Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV2);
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
    await env.BUCKET.put('aggregate-agent-test/admission-fault', 'before');
    vi.mocked(Date.now).mockReturnValue(now + 1000);
    expect(await alarm()).toBe(false);
    const frozen = await state();
    expect(frozen.pending).toMatchObject([{ agentVersion: 2, pushIndex: 1 }]);
    expect(frozen.predictions).toMatchObject([{ pushIndex: 1 }]);
    if (frozen.head === undefined) {
      expect.fail('Missing replacement materialization head');
    }
    const aggregateIndex = frozen.head.aggregateIndex + 1;
    const id = 'cmd_agent-account_01925cc0-0000-7000-8000-000000000001';
    const outcome = {
      result: { _tag: 'Success' as const, success: null },
      finalizedAt: new Date(now),
    };
    const dispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash: frozen.head.dispositionChainHash,
      aggregateIndex,
      commandId: id,
      outcome,
    });
    // Replay a delayed predecessor evaluation at the replacement’s next selected position.
    const command = Schema.decodeUnknownSync(
      Schema.toType(EvaluatedAggregateCommandSchema),
    )({
      ...ownerKey,
      id,
      commandName: 'expireAggregateReservation',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'arv_1' }),
      kind: 'agent',
      agentName: 'aggregate-expiry',
      agentVersion: 1,
      pushIndex: 1,
      aggregateIndex,
      outcome,
      dispositionChainHash,
      operations: [],
    });
    const repo = projection();
    const replay = await repo.agentVersionChainFanoutSubscriber(ownerKey);
    try {
      expect(
        (await replay.receive({ rows: [command], lastIndex: aggregateIndex }))
          .result._tag,
      ).toBe('Success');
    } finally {
      replay[Symbol.dispose]();
    }
    await repo.onAlarm();
    await expect
      .poll(
        async () =>
          (await agentHistory().getCheckpoint({ aggregateIndex })).result._tag,
      )
      .toBe('Success');
    const receiver = await node().nodeFanoutSubscriber(agentKey());
    try {
      const page = await selectedPage({
        afterIndex: frozen.head.aggregateIndex,
      });
      expect(page.rows).toMatchObject([{ id, aggregateIndex }]);
      expect(page.rows[0]).not.toHaveProperty('pushIndex');
      for (let attempt = 0; attempt < 2; attempt++) {
        expect((await receiver.receive(page)).result._tag).toBe('Success');
      }
    } finally {
      receiver[Symbol.dispose]();
    }
    const applied = await state();
    expect(applied.head).toMatchObject({
      aggregateIndex,
      dispositionChainHash,
    });
    expect(applied.predictions).toEqual(frozen.predictions);
    expect(applied.pending).toEqual(frozen.pending);
  } finally {
    Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV1);
  }
}, 20000);

it('bounds pending Agent publications and resumes the offered page after Chain recovery', async () => {
  const key = agentKey();
  const repo = projection();
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  expect((await repo.finishEnrollment()).result._tag).toBe('Success');
  const subscriber = await repo.agentVersionChainFanoutSubscriber(ownerKey);
  let previousDispositionChainHash = genesisDispositionChainHash();
  const rows = Array.from({ length: 65 }, (_, offset) => {
    const aggregateIndex = offset + 1;
    const id = `cmd_pending_${aggregateIndex}`;
    const outcome = {
      result: { _tag: 'Success' as const, success: null },
      finalizedAt: new Date(now),
    };
    const dispositionChainHash = advanceDispositionChainHash({
      previousDispositionChainHash,
      aggregateIndex,
      commandId: id,
      outcome,
    });
    previousDispositionChainHash = dispositionChainHash;
    return Schema.decodeUnknownSync(
      Schema.toType(EvaluatedAggregateCommandSchema),
    )({
      id,
      aggregateName: key.aggregateName,
      aggregateId: key.aggregateId,
      aggregateVersion: 1,
      aggregateIndex,
      commandName: 'expireAggregateReservation',
      contractVersion: 1,
      ...(offset < 4
        ? {
            kind: 'agent',
            agentName: offset === 1 ? 'other-expiry' : key.agentName,
            agentVersion: offset === 2 ? 2 : key.agentVersion,
            aggregateVersion: offset === 3 ? 2 : key.aggregateVersion,
            pushIndex: 1,
          }
        : { kind: 'system' }),
      payload: JSON.stringify({ reservationId: 'arv_1' }),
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
  let subscribed = true;
  try {
    expect(
      (await subscriber.receive({ rows, lastIndex: 65 })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'projection-publication-batch-too-large' },
    });
    const sourceHistory = await Effect.runPromise(
      getAggregateVersionChain({ key: ownerKey }),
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
      failure: { code: 'projection-publication-backlog-full' },
    });
    expect(
      await runInDurableObject(repo, ({ db, schema }) => ({
        head: db.select().from(schema.materializationHead).get()
          ?.aggregateIndex,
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
        success: { aggregateIndex: 65 },
      });
    expect(
      await runInDurableObject(repo, ({ db, schema }) =>
        db.select().from(schema.exposedCommandOutbox).all(),
      ),
    ).toEqual([]);
    const page = await selectedPage({ afterIndex: 0, maxIndex: 4 });
    const [origin, ...otherInstallations] = page.rows;
    expect(origin).toMatchObject({ pushIndex: 1 });
    expect(otherInstallations).toHaveLength(3);
    for (const command of otherInstallations) {
      expect(command).not.toHaveProperty('pushIndex');
    }
    const retained = await runInDurableObject(
      agentHistory(),
      ({ db, schema }) =>
        db
          .select({
            index: schema.exposedCommands.aggregateIndex,
            id: schema.exposedCommands.id,
          })
          .from(schema.exposedCommands)
          .orderBy(schema.exposedCommands.aggregateIndex)
          .all(),
    );
    expect(retained).toEqual(
      rows.map(row => ({ index: row.aggregateIndex, id: row.id })),
    );
  } finally {
    publication.mockRestore();
    if (subscribed) subscriber[Symbol.dispose]();
  }
}, 20000);

// 1. Lose the subscription reply. 2. Push before readiness. 3. Resume and evict.
it('resumes subscription at the committed snapshot and applies an overdue cancellation before the first alarm', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV2);
  try {
    const catalog = env.SYSTEM_REPO.getByName('system');
    const deployment = env.AGENT_TEST_SYSTEM_REPO.getByName('system');
    expect(
      (await deployment.acceptFixtureSystemSpec(makeSystemSpec({ system })))
        .result._tag,
    ).toBe('Success');
    await evictDurableObject(node());
    const callback = vi.spyOn(
      aggregateExpiryV2.wakeRules.reservationExpiry!.onWake,
      'program',
    );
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
      wakes: [{ resourceId: 'arv_1', at: now + 1000 }],
      producer: 0,
    });
    expect(await aggregateChainRows('agentNodeProducers')).toMatchObject([
      { agentVersion: 1 },
    ]);
    expect(await acknowledgedIndex()).toBe(1);

    // 2. Early delivery leaves both cursors at the snapshot.
    await change('arv_1', now + 1000, 'delete');
    await publishAgentChanges();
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
    expect((await catalog.initialize()).result).toEqual({
      _tag: 'Success',
      success: [],
    });
    await agentHistory().onAlarm();
    await expect.poll(acknowledgedIndex).toBe(2);
    expect(await state()).toMatchObject({
      initialization: { status: 'ready' },
      head: { aggregateIndex: 2 },
      wakes: [],
      producer: 0,
    });
    await evictDurableObject(node());
    expect(await alarm()).toBe(true);
    expect(await readChainInputs<IAdmission>('admission')).toEqual([]);
    expect(callback).not.toHaveBeenCalled();
    expect(snapshot).not.toHaveBeenCalled();
    expect(attempts).toHaveLength(failedSubscriptions + 1);
    expect(new Set(attempts)).toEqual(new Set([1]));
  } finally {
    Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV1);
  }
}, 20000);

// 1. Hold the cancellation. 2. Run expiry. 3. Check execution and resume fanout.
it('admits the local expiry during publication lag and refuses it after cancellation', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  const callback = vi.spyOn(
    aggregateExpiryV1.wakeRules.reservationExpiry!.onWake,
    'program',
  );
  // 1. The owner has published the deletion but the Agent append waits.
  using publication = await pauseAgentPublication();
  await change('arv_1', now + 1000, 'delete');
  await publication.waitForAppend();
  // 2. The local schedule still contains the expiry.
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(true);
  expect(callback).toHaveBeenCalledTimes(1);
  expect(await state()).toMatchObject({
    head: { aggregateIndex: 1 },
    wakes: [],
    producer: 1,
    predictions: [{ pushIndex: 1 }],
    pending: [],
  });
  // 3. The contract refuses the stale attempt without a mutation.
  await waitForOwnerPublication(3);
  const owner = await Effect.runPromise(
    getAggregateVersionChain({ key: ownerKey }),
  );
  expect(
    (await owner.getEvaluatedCommandPage({ afterIndex: 2 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      rows: [
        {
          commandName: 'expireAggregateReservation',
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
  await deliverAgentChanges();
  expect(await state()).toMatchObject({
    head: { aggregateIndex: 3 },
    wakes: [],
    predictions: [],
    producer: 1,
  });
}, 20000);

it.each([
  'explicit initialization',
  'same-hash registration followed by supersession',
])(
  'retries a failed installation on a later Aggregate on %s',
  async retry => {
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect((await catalog.initialize()).result).toEqual({
      _tag: 'Success',
      success: [],
    });
    await change('arv_1', now + 1000);
    aggregateExpirySelectorState.fail = true;
    await source().onAlarm();
    await expect
      .poll(async () => (await state()).initialization?.status)
      .toBe('initializationFailed');
    aggregateExpirySelectorState.fail = false;
    await evictDurableObject(node());
    await node().onAlarm();
    expect((await state()).initialization?.status).toBe('initializationFailed');
    if (retry === 'explicit initialization') {
      expect((await catalog.initialize()).result).toEqual({
        _tag: 'Success',
        success: [],
      });
    } else {
      const deployment = env.AGENT_TEST_SYSTEM_REPO.getByName('system');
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
      wakes: [{ resourceId: 'arv_1', at: now + 1000 }],
    });
  },
  20000,
);

it('retries Aggregate retirement after the Chain commits and the reply is lost', async () => {
  await change('arv_1', now + 1000);
  expect((await initialize()).result._tag).toBe('Success');
  const deployedCatalog = env.AGENT_TEST_SYSTEM_REPO.getByName('system');
  await env.BUCKET.put(chainControl + 'lose-retirement-reply', '');
  try {
    Reflect.deleteProperty(agents, 'aggregate-expiry');
    expect(
      (
        await deployedCatalog.acceptFixtureSystemSpec(
          makeSystemSpec({ system }),
        )
      ).result._tag,
    ).toBe('Success');
    const catalog = env.SYSTEM_REPO.getByName('system');
    const interrupted = await catalog.initialize().then(
      reply => reply.result._tag === 'Failure',
      () => true,
    );
    expect(interrupted).toBe(true);
    expect((await catalog.initialize()).result).toMatchObject({
      _tag: 'Success',
      success: [],
    });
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
  } finally {
    Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV1);
  }
}, 20000);

it('waits for each covered Aggregate activation and recovers a committed snapshot before activation', async () => {
  const catalog = env.SYSTEM_REPO.getByName('system');
  const deployedCatalog = env.AGENT_TEST_SYSTEM_REPO.getByName('system');
  const pending = async () => {
    const { result } = await catalog.getRepoTableRows({
      tableName: 'pendingAggregateAgentRetirements',
    });
    if (result._tag === 'Failure') throw new Error(result.failure.message);
    return result.success.rows;
  };
  expect((await source().awaitStartup()).result._tag).toBe('Success');
  await initialize();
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
  try {
    expect(
      (
        await deployedCatalog.acceptFixtureSystemSpec(
          makeSystemSpec({ system }),
        )
      ).result._tag,
    ).toBe('Success');
    expect((await catalog.initialize()).result._tag).toBe('Success');
    const old: IAdmission = {
      source: {
        systemId: ownerKey.systemId,
        aggregateName: ownerKey.aggregateName,
        aggregateId: ownerKey.aggregateId,
        agentName: 'aggregate-expiry',
      },
      pushIndex: 1,
      command: {
        kind: 'agent',
        aggregateName: ownerKey.aggregateName,
        aggregateId: ownerKey.aggregateId,
        aggregateVersion: 1,
        agentName: 'aggregate-expiry',
        agentVersion: 1,
        commandName: 'expireAggregateReservation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId: 'arv_1' }),
      },
    };
    const independent = {
      ...old,
      source: { ...old.source, agentName: newName },
      command: { ...old.command, agentName: newName },
    };
    expect(
      (await source().admitFromAggregateAgentNode(independent)).result._tag,
    ).toBe('Success');
    expect((await catalog.registerAggregate(second)).result._tag).toBe(
      'Success',
    );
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
    const hold = chainControl + 'hold-snapshot';
    const paused = chainControl + 'snapshot-paused';
    const beforeActivation =
      chainControl + 'before-activation/' + ownerKey.aggregateId;
    await env.BUCKET.put(hold, '');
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
      await expect
        .poll(async () => !!(await env.BUCKET.head(paused)))
        .toBe(true);
      await expect
        .poll(pending)
        .toMatchObject([
          { aggregateId: ownerKey.aggregateId, admissionRetired: false },
        ]);
      expect(finished).toBe(false);
      const switched = env.AGGREGATE_CHAIN.getByName(
        `ac_${ownerKey.systemId}/${second.aggregateId}/agent-account`,
      );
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
      ).toMatchObject({
        _tag: 'Success',
        success: { agentVersion: 2, acknowledgedPushIndex: 1 },
      });
      expect(
        (await source().admitFromAggregateAgentNode(old)).result._tag,
      ).toBe('Success');
    } finally {
      await env.BUCKET.delete(hold);
    }
    expect(await promotion).toBe(true);
    snapshot.mockRestore();
    expect((await source().admitFromAggregateAgentNode(old)).result._tag).toBe(
      'Success',
    );
    expect((await state()).wakes).toEqual([]);
    expect(
      await runInDurableObject(node(), (_, ctx) => ctx.storage.getAlarm()),
    ).not.toBeNull();
    await evictDurableObject(node());
    await env.BUCKET.delete(beforeActivation);
    await waitForOwnerPublication(2);
    await publishAgentChanges();
    const recapture = vi.spyOn(
      AggregateAgentVersionRepo.prototype,
      'getNodeSnapshot',
    );
    await node().onAlarm();
    expect(
      (await source().admitFromAggregateAgentNode(old)).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'agent-node-producer-version-conflict' },
    });
    expect((await catalog.initialize()).result).toMatchObject({
      _tag: 'Success',
      success: [],
    });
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
      const stub = env.AGGREGATE_AGENT_NODE_REPO.getByName(
        `aanr_${ownerKey.systemId}/agent-account/${aggregateId}/${agentName}`,
      );
      return runInDurableObject(stub, ({ db, schema }) =>
        db.select().from(schema.initializationState).get(),
      );
    };
    for (const aggregateId of [ownerKey.aggregateId, second.aggregateId]) {
      expect(await installation(aggregateId, 'aggregate-expiry')).toMatchObject(
        {
          status: 'ready',
          agentVersion: 2,
        },
      );
    }
    const added = projection(agentKey(newName, 1));
    const addedSnapshot = () =>
      runInDurableObject(added, instance => instance.getNodeSnapshot());
    const history = await Effect.runPromise(
      getAggregateVersionChain({ key: ownerKey }),
    );
    const expectAddedCursor = async (acknowledgedAggregateIndex: number) => {
      await expect
        .poll(
          async () => {
            const { result }: IRpcEnvelope<IRepoTableData> =
              await history.getRepoTableRows({
                tableName: 'agentVersionChainFanoutSubscribers',
              });
            return result;
          },
          { timeout: 3_000 },
        )
        .toMatchObject({
          _tag: 'Success',
          success: {
            rows: expect.arrayContaining([
              {
                agentName: newName,
                agentVersion: 1,
                acknowledgedAggregateIndex,
              },
            ]),
          },
        });
    };
    await change('arv_added', now + 1000);
    await history.onAlarm();
    await expect
      .poll(async () => (await addedSnapshot()).result, { timeout: 3_000 })
      .toMatchObject({
        _tag: 'Success',
        success: { aggregateIndex: 4, resources: [{ id: 'arv_added' }] },
      });
    await evictDurableObject(deployedCatalog);
    await env.BUCKET.delete(pausedRetirement);
    await deployedCatalog.onAlarm();
    await expect.poll(pending).toEqual([]);
    await expectAddedCursor(4);
    await change('arv_added', now + 2000, 'update');
    await history.onAlarm();
    await expectAddedCursor(5);
    expect((await addedSnapshot()).result).toMatchObject({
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
    const chain = env.AGGREGATE_CHAIN.getByName(
      `ac_${ownerKey.systemId}/${third}/agent-account`,
    );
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
  } finally {
    Reflect.deleteProperty(agents, newName);
    Reflect.set(agents, 'aggregate-expiry', aggregateExpiryV1);
  }
}, 20000);
