import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemSpec } from '@zerospin/core/system/types';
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
type ITransition = Parameters<AggregateChain['activateAgentVersion']>[0];

const chainControl = 'aggregate-agent-test/';
const ownerKey = {
  systemId: getInstanceSystemId(),
  aggregateName: 'agentAccount',
  aggregateId: 'acc_agent',
  aggregateVersion: 1,
};
const now = Date.UTC(2030, 0, 1);
const node = () =>
  env.AGGREGATE_AGENT_NODE_REPO.getByName(
    `aanr_${getInstanceSystemId()}/agentAccount/acc_agent/aggregateExpiry`,
  );
const source = () =>
  env.AGGREGATE_CHAIN.getByName(
    `ac_${getInstanceSystemId()}/acc_agent/agentAccount`,
  );
let position = 0;
beforeEach(async () => {
  await reset();
  resetAggregateExpirySelectorState();
  Reflect.set(system.aggregateAgents.agentAccount.aggregateExpiry, 'active', 1);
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
  Reflect.set(system.aggregateAgents.agentAccount.aggregateExpiry, 'active', 1);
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
  agentName = 'aggregateExpiry',
  agentVersion = system.aggregateAgents.agentAccount.aggregateExpiry.active,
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
      aggregateName: 'agentAccount',
      aggregateId: 'acc_agent',
    },
    position: { sourceIndex: index, operationIndex: 0 },
    command: {
      id: `cmd_agent_${index}`,
      commandName,
      contractVersion: 1,
      payload: JSON.stringify(payload),
      aggregateName: 'agentAccount',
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
        agentName: 'aggregateExpiry',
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
    { id: admitted.command.id },
  ]);
  publication.mockRestore();
  expect(
    (await source().admitFromAggregateAgentNode(admitted)).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { agentVersion: 1, acknowledgedPushIndex: 1 },
  });
  expect(admitted.command).toMatchObject({
    kind: 'agent',
    agentName: 'aggregateExpiry',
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
          id: 'cmd_wrong_owner',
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
  expect(installed.pending).toMatchObject([{ id: offered.command.id }]);
  expect(installed.wakes).toMatchObject([{ resourceId: 'arv_2' }]);
  await evictDurableObject(node());
  expect(await state()).toEqual(installed);
  await env.BUCKET.delete(chainControl + 'lose-admission-reply');
  await clearChainInputs('admission');
  await initialize();
  expect(await readChainInputs<IAdmission>('admission')).toEqual([offered]);
  expect((await state()).pending).toEqual([]);
  expect(
    (await source().getAggregateCommand({ aggregateIndex: 3 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id: offered.command.id },
  });
  expect(
    (await source().getAggregateCommand({ aggregateIndex: 4 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: null,
  });
}, 20000);

it('bounds pending Agent publications and resumes the offered page after Chain recovery', async () => {
  const key = {
    systemId: getInstanceSystemId(),
    aggregateName: 'agentAccount',
    aggregateId: 'acc_agent',
    aggregateVersion: 1,
    agentName: 'aggregateExpiry',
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
      kind: 'system',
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
  const publication = vi.spyOn(
    AggregateAgentVersionChain.prototype,
    'appendExposedCommands',
  );
  await change('arv_1', now + 1000);
  expect((await initialize()).result).toMatchObject({ _tag: 'Success' });
  await change('arv_1', now + 500, 'update');
  await change('arv_1', now + 1000, 'delete');
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(true);
  expect((await state()).wakes).toEqual([]);
  expect((await state()).producer).toBe(0);
  const published = publication.mock.calls.flatMap(([page]) => page.commands);
  expect(
    published.find(command => command.id === 'cmd_agent_2')?.delta,
  ).toMatchObject({
    upserted: [{ id: 'arv_1', expiresAt: now + 500 }],
    deleted: [],
  });
  expect(
    published.find(command => command.id === 'cmd_agent_3')?.delta,
  ).toEqual({
    upserted: [],
    deleted: [{ modelName: 'agentReservation', id: 'arv_1' }],
  });
}, 20000);

it('resumes a stopped Aggregate producer after its transition acknowledgement is lost', async () => {
  await change('arv_1', now + 1000);
  expect((await initialize()).result._tag).toBe('Success');
  const registry = system.aggregateAgents.agentAccount;
  const declaration = registry.aggregateExpiry;
  const deployedCatalog = env.AGENT_TEST_SYSTEM_REPO.getByName('system');
  await clearChainInputs('transition');
  await env.BUCKET.put(chainControl + 'lose-transition-reply', '');
  try {
    Reflect.deleteProperty(registry, 'aggregateExpiry');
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
    await evictDurableObject(node());
    expect((await node().initialize(false, null, 1)).result._tag).toBe(
      'Success',
    );
    const transitions = await readChainInputs<ITransition>('transition');
    expect(transitions).toHaveLength(2);
    expect(transitions[1]).toEqual(transitions[0]);
    expect((await state()).initialization?.status).toBe('stopped');
    expect((await state()).producer).toBe(0);
    expect(
      await runInDurableObject(node(), (_, ctx) => ctx.storage.getAlarm()),
    ).toBeNull();
  } finally {
    Reflect.set(registry, 'aggregateExpiry', declaration);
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
        repoName: `aanr_${ownerKey.systemId}/agentAccount/acc_agent/aggregateExpiry`,
      },
    ],
  });
  const agents = system.aggregateAgents.agentAccount;
  const newName = 'additionalExpiry';
  Reflect.set(agents, newName, {
    active: 1,
    releases: {
      1: { ...agents.aggregateExpiry.releases[1], agentName: newName },
    },
  });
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
        agentName: 'aggregateExpiry',
      },
      pushIndex: 1,
      command: {
        kind: 'agent',
        id: 'cmd_before_activation',
        aggregateName: ownerKey.aggregateName,
        aggregateId: ownerKey.aggregateId,
        aggregateVersion: 1,
        agentName: 'aggregateExpiry',
        agentVersion: 1,
        commandName: 'expireAggregateReservation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId: 'arv_1' }),
      },
    };
    const independent = {
      ...old,
      source: { ...old.source, agentName: newName },
      command: {
        ...old.command,
        id: 'cmd_unrelated_first' as const,
        agentName: newName,
      },
    };
    expect(
      (await source().admitFromAggregateAgentNode(independent)).result._tag,
    ).toBe('Success');
    expect((await catalog.registerAggregate(second)).result._tag).toBe(
      'Success',
    );
    Reflect.set(agents.aggregateExpiry, 'active', 2);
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
      await expect.poll(pending).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            aggregateId: second.aggregateId,
            admissionRetired: true,
          }),
          expect.objectContaining({
            aggregateId: ownerKey.aggregateId,
            admissionRetired: false,
          }),
        ]),
      );
      expect(finished).toBe(false);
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
    await evictDurableObject(node());
    await env.BUCKET.delete(beforeActivation);
    const recapture = vi.spyOn(
      AggregateAgentVersionRepo.prototype,
      'getNodeSnapshot',
    );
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
          command: { ...independent.command, id: 'cmd_unrelated_second' },
        })
      ).result,
    ).toMatchObject({ _tag: 'Success', success: { acknowledgedPushIndex: 2 } });
    expect(
      await deployedCatalog.onAlarm().then(
        () => '',
        error => String(error),
      ),
    ).toContain('pause subscription retirement');
    expect(await pending()).toMatchObject([
      { aggregateId: ownerKey.aggregateId, admissionRetired: true },
    ]);
    const installation = async (aggregateId: string, agentName: string) => {
      const stub = env.AGGREGATE_AGENT_NODE_REPO.getByName(
        `aanr_${ownerKey.systemId}/agentAccount/${aggregateId}/${agentName}`,
      );
      return runInDurableObject(stub, ({ db, schema }) =>
        db.select().from(schema.initializationState).get(),
      );
    };
    for (const aggregateId of [ownerKey.aggregateId, second.aggregateId]) {
      expect(await installation(aggregateId, 'aggregateExpiry')).toMatchObject({
        status: 'ready',
        agentVersion: 2,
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
      success: { aggregateIndex: 4, resources: [{ id: 'arv_added' }] },
    });
    await evictDurableObject(deployedCatalog);
    await env.BUCKET.delete(pausedRetirement);
    await deployedCatalog.onAlarm();
    expect(await pending()).toEqual([]);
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
      agentName: 'aggregateExpiry',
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
      `ac_${ownerKey.systemId}/${third}/agentAccount`,
    );
    expect((await chain.awaitStartup()).result._tag).toBe('Success');
    await chain.onAlarm();
    expect(await installation(third, 'aggregateExpiry')).toMatchObject({
      agentVersion: 2,
    });
    expect(await installation(third, newName)).toMatchObject({
      agentVersion: 1,
    });
  } finally {
    Reflect.deleteProperty(agents, newName);
    Reflect.set(agents.aggregateExpiry, 'active', 1);
  }
}, 20000);
