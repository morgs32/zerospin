import { AggregateAgentNodeRepo } from '@zerospin/agent-worker/AgentNodeRepos';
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

import { resetAggregateExpirySelectorState } from './aggregateExpiryControls.ts';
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
type ITransition = Parameters<AggregateChain['transitionAgentNodeProducer']>[0];

const chainControl = 'aggregate-agent-test/';
const ownerKey = {
  systemId: getInstanceSystemId(),
  aggregateName: 'agent-account',
  aggregateId: 'acc_agent',
  aggregateVersion: 1,
};
const now = Date.UTC(2030, 0, 1);
const node = () =>
  env.AGGREGATE_AGENT_NODE_REPO.getByName(
    `aanr_${getInstanceSystemId()}/agent-account/acc_agent/aggregate-expiry`,
  );
const source = () =>
  env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_agent/agent-account`,
  );
let position = 0;
beforeEach(async () => {
  await reset();
  resetAggregateExpirySelectorState();
  Reflect.set(
    system.aggregateAgents['agent-account']['aggregate-expiry'],
    'active',
    1,
  );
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
  Reflect.set(
    system.aggregateAgents['agent-account']['aggregate-expiry'],
    'active',
    1,
  );
  await reset();
});
function chainInputRecords(kind: 'admission' | 'transition') {
  return env.BUCKET.list({ prefix: chainControl + kind + '/' });
}

async function readChainInputs<Input>(kind: 'admission' | 'transition') {
  const records = await chainInputRecords(kind);
  return Promise.all(
    records.objects.map(async ({ key }) => {
      const record = await env.BUCKET.get(key);
      if (record === null) throw new Error('Missing root Chain input ' + key);
      return record.json<Input>();
    }),
  );
}

async function clearChainInputs(kind: 'admission' | 'transition') {
  const records = await chainInputRecords(kind);
  await env.BUCKET.delete(records.objects.map(({ key }) => key));
}

function projection(
  agentName = 'aggregate-expiry',
  agentVersion = system.aggregateAgents['agent-account']['aggregate-expiry']
    .active,
) {
  if (agentVersion === undefined) throw new Error('No selected Agent');
  return env.AGGREGATE_AGENT_VERSION_REPO.getByName(
    Effect.runSync(
      aggregateAgentVersionRepoNameUtils.makeName({
        ...ownerKey,
        agentName,
        agentVersion,
      }),
    ),
  );
}

async function finishScheduledInitialization() {
  const repo = projection();
  const owner = await Effect.runPromise(
    getAggregateVersionChain({ key: ownerKey }),
  );
  await repo.onAlarm();
  await owner.onAlarm();
  await repo.onAlarm();
  await node().onAlarm();
}

async function initialize() {
  const result = await node().initialize();
  if (result.result._tag === 'Failure') {
    throw new Error(result.result.failure.message);
  }
  await finishScheduledInitialization();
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
  // Both retained owner releases must enroll before AggregateChain compacts its 64-command window.
  const secondOwner = await Effect.runPromise(
    getAggregateVersionRepo({ key: { ...ownerKey, aggregateVersion: 2 } }),
  );
  expect((await secondOwner.awaitStartup()).result._tag).toBe('Success');
  for (let i = 1; i <= 64; i++) await change(`arv_${i}`, now + 1000);
  await change('arv_deleted', now + 1000);
  await change('arv_deleted', now + 1000, 'delete');
  const repo = projection();
  await repo.onAlarm();
  expect(
    await runInDurableObject(repo, ({ db, schema }) =>
      db.select().from(schema.branchImport).get(),
    ),
  ).toMatchObject({ lastIndex: 64, caughtUpThrough: null });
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
  expect(
    await runInDurableObject(repo, instance =>
      instance.onAlarm().then(
        () => true,
        () => false,
      ),
    ),
  ).toBe(false);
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
  const owner = await Effect.runPromise(
    getAggregateVersionChain({ key: ownerKey }),
  );
  const history = env.AGGREGATE_AGENT_VERSION_CHAIN.getByName(
    Effect.runSync(
      aggregateAgentVersionChainNameUtils.makeName({
        ...ownerKey,
        agentVersion: 1,
        agentName: 'aggregate-expiry',
      }),
    ),
  );
  expect(
    (await history.getCheckpoint({ aggregateIndex: 66 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      aggregateIndex: 66,
      dispositionChainHash: initial?.dispositionChainHash,
    },
  });
  await owner.onAlarm();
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
  await finishScheduledInitialization();
  expect((await state()).predictions).toEqual([]);
  expect((await state()).producer).toBe(1);
  const producer = {
    agentName: admitted.command.agentName,
    agentVersion: admitted.command.agentVersion,
  };
  expect(
    (await source().transitionAgentNodeProducer({ ...producer, active: false }))
      .result._tag,
  ).toBe('Success');
  expect(
    (await source().admitFromAggregateAgentNode(admitted)).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'agent-node-producer-version-conflict' },
  });
  expect(
    (await source().transitionAgentNodeProducer({ ...producer, active: true }))
      .result._tag,
  ).toBe('Failure');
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
  expect(await alarm()).toBe(false);
  expect((await state()).predictions).toEqual([]);
  expect((await state()).pending).toEqual(installed.pending);
  await env.BUCKET.delete(chainControl + 'lose-admission-reply');
  await clearChainInputs('admission');
  await initialize();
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
  const publication = vi
    .spyOn(AggregateAgentVersionChain.prototype, 'appendExposedCommands')
    .mockRejectedValue(new Error('hold selection'));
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
  await alarm(); // Selected history is still held while the admission acknowledgement clears delivery.
  expect((await state()).pending).toEqual([]);
  expect((await state()).predictions).toMatchObject([{ pushIndex: 1 }]);
  publication.mockRestore();
  await finishScheduledInitialization();
  expect((await state()).predictions).toEqual([]);
  const key = { ...ownerKey, agentName: 'aggregate-expiry', agentVersion: 1 };
  const history = env.AGGREGATE_AGENT_VERSION_CHAIN.getByName(
    Effect.runSync(aggregateAgentVersionChainNameUtils.makeName(key)),
  );
  const page = await runInDurableObject(history, chain =>
    chain.nodeFanout.getPage({ afterIndex: 1 }),
  );
  if (page.result._tag === 'Failure') expect.fail(JSON.stringify(page.result));
  expect(page.result.success.rows).toMatchObject([
    { pushIndex: 1, aggregateIndex: 2 },
  ]);
  const receiver = await node().nodeFanoutSubscriber(key);
  try {
    expect((await receiver.receive(page.result.success)).result._tag).toBe(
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
      return tableRows('commandProgress');
    })
    .toMatchObject([{ compactedThroughIndex: 2 }]);
  const progress = await tableRows('commandProgress');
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
  expect(await tableRows('commandProgress')).toEqual(progress);
  expect(
    (await source().getAggregateCommand({ aggregateIndex: 3 })).result,
  ).toEqual({ _tag: 'Success', success: null });
  expect(
    (
      await source().transitionAgentNodeProducer({
        agentName: key.agentName,
        agentVersion: 2,
        active: true,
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
  const declaration =
    system.aggregateAgents['agent-account']['aggregate-expiry'];
  Reflect.set(declaration, 'active', 2);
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
    await finishScheduledInitialization();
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
    const key = { ...ownerKey, agentName: 'aggregate-expiry', agentVersion: 2 };
    const history = env.AGGREGATE_AGENT_VERSION_CHAIN.getByName(
      Effect.runSync(aggregateAgentVersionChainNameUtils.makeName(key)),
    );
    const receiver = await node().nodeFanoutSubscriber(key);
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const page = await runInDurableObject(history, chain =>
          chain.nodeFanout.getPage({ afterIndex: frozen.head!.aggregateIndex }),
        );
        if (page.result._tag === 'Failure') {
          expect.fail(JSON.stringify(page.result));
        }
        expect(page.result.success.rows).toMatchObject([
          { id, aggregateIndex },
        ]);
        expect(page.result.success.rows[0]).not.toHaveProperty('pushIndex');
        expect((await receiver.receive(page.result.success)).result._tag).toBe(
          'Success',
        );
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
    Reflect.set(declaration, 'active', 1);
  }
}, 20000);

it('bounds pending Agent publications and resumes the offered page after Chain recovery', async () => {
  const key = {
    systemId: getInstanceSystemId(),
    aggregateName: 'agent-account',
    aggregateId: 'acc_agent',
    aggregateVersion: 1,
    agentName: 'aggregate-expiry',
    agentVersion: 1,
  };
  const repo = env.AGGREGATE_AGENT_VERSION_REPO.getByName(
    Effect.runSync(aggregateAgentVersionRepoNameUtils.makeName(key)),
  );
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  await repo.onAlarm();
  const subscriber = await repo.agentVersionChainFanoutSubscriber({
    systemId: key.systemId,
    aggregateName: key.aggregateName,
    aggregateId: key.aggregateId,
    aggregateVersion: key.aggregateVersion,
  });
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
    await sourceHistory.onAlarm();
    await repo.onAlarm();
    expect(
      (await runInDurableObject(repo, instance => instance.getNodeSnapshot()))
        .result,
    ).toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex: 65 },
    });
    expect(
      await runInDurableObject(repo, ({ db, schema }) =>
        db.select().from(schema.exposedCommandOutbox).all(),
      ),
    ).toEqual([]);
    const history = env.AGGREGATE_AGENT_VERSION_CHAIN.getByName(
      Effect.runSync(aggregateAgentVersionChainNameUtils.makeName(key)),
    );
    for (let delivery = 0; delivery < 2; delivery++) {
      const page = await runInDurableObject(history, chain =>
        chain.nodeFanout.getPage({ afterIndex: 0, maxIndex: 4 }),
      );
      if (page.result._tag === 'Failure') {
        expect.fail(JSON.stringify(page.result));
      }
      const [origin, ...otherInstallations] = page.result.success.rows;
      expect(origin).toMatchObject({ pushIndex: 1 });
      expect(otherInstallations).toHaveLength(3);
      for (const command of otherInstallations) {
        expect(command).not.toHaveProperty('pushIndex');
      }
    }
    const retained = await runInDurableObject(history, ({ db, schema }) =>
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

it('processes the captured command backlog before firing an obsolete wake', async () => {
  await change('arv_1', now + 1000);
  expect((await initialize()).result).toMatchObject({ _tag: 'Success' });
  const append = AggregateAgentVersionChain.prototype.appendExposedCommands;
  const publication = vi
    .spyOn(AggregateAgentVersionChain.prototype, 'appendExposedCommands')
    .mockRejectedValue(new Error('Selected changes delayed'));
  await change('arv_1', now + 500, 'update');
  await change('arv_1', now + 1000, 'delete');
  const owner = await Effect.runPromise(
    getAggregateVersionChain({ key: ownerKey }),
  );
  await expect
    .poll(
      async () =>
        (await owner.getEvaluatedCommandPage({ afterIndex: 0, maxIndex: 0 }))
          .result,
    )
    .toMatchObject({ _tag: 'Success', success: { lastIndex: 3 } });
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(false);
  expect(await state()).toMatchObject({
    wakes: [{ resourceId: 'arv_1', at: now + 1000 }],
    producer: 0,
  });

  publication.mockClear().mockImplementation(append);
  await finishScheduledInitialization();
  expect(await state()).toMatchObject({
    head: { aggregateIndex: 3 },
    wakes: [],
    producer: 0,
  });
  const published = publication.mock.calls.flatMap(([page]) => page.commands);
  expect(
    published.find(command => command.aggregateIndex === 2)?.delta,
  ).toMatchObject({
    upserted: [{ id: 'arv_1', expiresAt: now + 500 }],
    deleted: [],
  });
  expect(
    published.find(command => command.aggregateIndex === 3)?.delta,
  ).toEqual({
    upserted: [],
    deleted: [{ modelName: 'agentReservation', id: 'arv_1' }],
  });
}, 20000);

it('resumes a stopped Aggregate producer after its transition acknowledgement is lost', async () => {
  await change('arv_1', now + 1000);
  expect((await initialize()).result._tag).toBe('Success');
  const registry = system.aggregateAgents['agent-account'];
  const declaration = registry['aggregate-expiry'];
  const deployedCatalog = env.AGENT_TEST_SYSTEM_REPO.getByName('system');
  await clearChainInputs('transition');
  await env.BUCKET.put(chainControl + 'lose-transition-reply', '');
  try {
    Reflect.deleteProperty(registry, 'aggregate-expiry');
    expect(
      (
        await deployedCatalog.acceptFixtureSystemSpec(
          makeSystemSpec({ system }),
        )
      ).result._tag,
    ).toBe('Success');
    await evictDurableObject(node());
    const interrupted = await node()
      .initialize(false, null, 1)
      .then(
        result => result.result._tag === 'Failure',
        () => true,
      );
    expect(interrupted).toBe(true);
    expect((await state()).initialization?.status).toBe('stopping');
    expect((await state()).wakes).toEqual([]);
    await evictDurableObject(node());
    vi.mocked(Date.now).mockReturnValue(now + 1000);
    expect(await alarm()).toBe(true);
    const transitions = await readChainInputs<ITransition>('transition');
    expect(transitions).toHaveLength(2);
    expect(transitions[1]).toEqual(transitions[0]);
    expect((await state()).initialization?.status).toBe('stopped');
    expect((await state()).producer).toBe(0);
    expect(
      await runInDurableObject(node(), (_, ctx) => ctx.storage.getAlarm()),
    ).toBeNull();
  } finally {
    Reflect.set(registry, 'aggregate-expiry', declaration);
  }
}, 20000);

it('recovers deployment scheduling for every registered Aggregate and schedules later registrations', async () => {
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
  expect((await catalog.registerAggregate(second)).result._tag).toBe('Success');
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
  const agents = system.aggregateAgents['agent-account'];
  const newName = 'additional-expiry';
  Reflect.set(agents, newName, {
    active: 1,
    releases: {
      1: { ...agents['aggregate-expiry'].releases[1], agentName: newName },
    },
  });
  Reflect.set(agents['aggregate-expiry'], 'active', 2);
  try {
    const candidate = makeSystemSpec({ system });
    expect(
      (await deployedCatalog.acceptFixtureSystemSpec(candidate)).result._tag,
    ).toBe('Success');
    expect(await deployedCatalog.getRecoveryAlarm()).not.toBeNull();
    await evictDurableObject(node());
    expect(await pending()).toHaveLength(2);
    await env.BUCKET.put(chainControl + 'lose-transition-reply', '');
    const interrupted = () =>
      catalog.initialize().then(
        reply => reply.result._tag === 'Failure',
        () => true,
      );
    expect(await interrupted()).toBe(true);
    expect(await deployedCatalog.getRecoveryAlarm()).not.toBeNull();
    const schedule = vi
      .spyOn(AggregateAgentNodeRepo.prototype, 'initialize')
      .mockRejectedValueOnce(new Error('pause Node scheduling'));
    expect(await interrupted()).toBe(true);
    schedule.mockRestore();
    expect(await deployedCatalog.getRecoveryAlarm()).not.toBeNull();
    expect(await pending()).toMatchObject([
      { admissionRetired: true },
      { admissionRetired: true },
    ]);
    const pausedRetirement =
      chainControl + 'pause-retirement/' + ownerKey.aggregateId;
    await env.BUCKET.put(pausedRetirement, '');
    expect(
      await deployedCatalog.onAlarm().then(
        () => '',
        error => String(error),
      ),
    ).toContain('pause subscription retirement');
    expect(await pending()).toMatchObject([
      { aggregateId: ownerKey.aggregateId, admissionRetired: true },
    ]);
    expect(await deployedCatalog.getRecoveryAlarm()).not.toBeNull();
    await projection().onAlarm();
    let capturing = false;
    const release = Promise.withResolvers<void>();
    const capture = AggregateAgentVersionRepo.prototype.getNodeSnapshot;
    const snapshot = vi
      .spyOn(AggregateAgentVersionRepo.prototype, 'getNodeSnapshot')
      .mockImplementationOnce(async function (this: AggregateAgentVersionRepo) {
        capturing = true;
        await release.promise;
        return capture.call(this);
      });
    const installing = node().onAlarm();
    try {
      await expect.poll(() => capturing).toBe(true);
      expect((await catalog.initialize()).result).toMatchObject({
        _tag: 'Success',
        success: [],
      });
      expect((await state()).initialization?.status).toBe('initializing');
    } finally {
      release.resolve();
      await installing;
      snapshot.mockRestore();
    }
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
          status:
            aggregateId === ownerKey.aggregateId ? 'ready' : 'initializing',
          agentVersion: 2,
        },
      );
      expect(await installation(aggregateId, newName)).toMatchObject({
        status: 'initializing',
        agentVersion: 1,
      });
    }
    const added = projection(newName, 1);
    const addedSnapshot = () =>
      runInDurableObject(added, instance => instance.getNodeSnapshot());
    const history = await Effect.runPromise(
      getAggregateVersionChain({ key: ownerKey }),
    );
    const expectAddedCursor = async (acknowledgedAggregateIndex: number) => {
      const { result } = await history.getRepoTableRows({
        tableName: 'agentVersionChainFanoutSubscribers',
      });
      expect(result).toMatchObject({
        _tag: 'Success',
        success: {
          rows: expect.arrayContaining([
            { agentName: newName, agentVersion: 1, acknowledgedAggregateIndex },
          ]),
        },
      });
    };
    await change('arv_added', now + 1000);
    await added.onAlarm();
    expect((await addedSnapshot()).result).toMatchObject({
      _tag: 'Success',
      success: { aggregateIndex: 1, resources: [{ id: 'arv_added' }] },
    });
    await env.BUCKET.delete(pausedRetirement);
    await deployedCatalog.onAlarm();
    expect(await pending()).toEqual([]);
    await expectAddedCursor(1);
    await change('arv_added', now + 2000, 'update');
    await history.onAlarm();
    await expectAddedCursor(2);
    expect((await addedSnapshot()).result).toMatchObject({
      _tag: 'Success',
      success: {
        aggregateIndex: 2,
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
    expect(await installation(third, 'aggregate-expiry')).toMatchObject({
      agentVersion: 2,
    });
    expect(await installation(third, newName)).toMatchObject({
      agentVersion: 1,
    });
  } finally {
    Reflect.deleteProperty(agents, newName);
    Reflect.set(agents['aggregate-expiry'], 'active', 1);
  }
}, 20000);
