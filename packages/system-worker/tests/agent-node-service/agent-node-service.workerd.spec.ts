import { ServiceAgentNodeRepo } from '@zerospin/agent-worker/AgentNodeRepos';
import { makeAgentCommandRef } from '@zerospin/core/agent/makeAgentCommandRef';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { evictDurableObject, reset, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { sql } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { getServiceVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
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

import {
  resetServiceExpirySelectorState,
  serviceExpirySelectorState as selector,
} from './serviceExpiryControls.ts';
import { serviceExpiryV1 as agent } from './serviceExpiryV1.ts';
import { serviceExpiryV2 } from './serviceExpiryV2.ts';
import { system } from './system.ts';

type IAdmission = Parameters<ServiceChain['admitFromServiceAgentNode']>[0];
type IRegistration = Parameters<SystemRepo['registerRepo']>[0];

const rootControl = 'service-agent-test/';
const admissionFault = rootControl + 'admission-fault';
const ownerKey = {
  systemId: getInstanceSystemId(),
  serviceName: 'agentReservations',
  serviceVersion: 1,
};
const now = Date.UTC(2030, 0, 1);
const node = () =>
  env.SERVICE_AGENT_NODE_REPO.getByName(
    `sanr_${getInstanceSystemId()}/agentReservations/serviceExpiry`,
  );
const source = () =>
  env.SERVICE_CHAIN.getByName(`sc_${getInstanceSystemId()}/agentReservations`);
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
  Reflect.set(
    system.serviceAgents.agentReservations.serviceExpiry,
    'active',
    1,
  );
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
  Reflect.set(
    system.serviceAgents.agentReservations.serviceExpiry,
    'active',
    1,
  );
  await reset();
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
  const agentVersion =
    system.serviceAgents.agentReservations.serviceExpiry.active;
  if (agentVersion === undefined) throw new Error('No selected Agent');
  return env.SERVICE_AGENT_VERSION_REPO.getByName(
    Effect.runSync(
      serviceAgentVersionRepoNameUtils.makeName({
        ...ownerKey,
        agentName: 'serviceExpiry',
        agentVersion,
      }),
    ),
  );
}

async function finishScheduledInitialization() {
  const repo = projection();
  const owner = await Effect.runPromise(
    getServiceVersionChain({ key: ownerKey }),
  );
  await repo.onAlarm();
  await owner.onAlarm();
  await repo.onAlarm();
  await node().onAlarm();
}

async function initialize() {
  const result = await node().initialize();
  if (result.result._tag === 'Failure') {
    throw new Error(JSON.stringify(result.result.failure));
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
      serviceName: 'agentReservations',
    },
    position: { sourceIndex: index, operationIndex: 0 },
    command: {
      id: `cmd_agent_${index}`,
      commandName,
      contractVersion: 1,
      payload: JSON.stringify(payload),
      serviceName: 'agentReservations',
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
  expect(
    published.find(command => command.id === 'cmd_agent_1'),
  ).toBeUndefined();
  expect(
    published.find(command => command.id === 'cmd_agent_2')?.delta,
  ).toMatchObject({
    upserted: [{ id: 'arv_1', expiresAt: now + 1000 }],
    deleted: [],
  });
  expect(
    published.find(command => command.id === 'cmd_agent_3')?.delta,
  ).toEqual({
    upserted: [],
    deleted: [{ modelName: 'agentReservation', id: 'arv_1' }],
  });
});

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
  vi.mocked(Date.now).mockReturnValue(now + 2000);
  expect(await alarm()).toBe(true);
  expect((await state()).wakes).toEqual([]);
  expect((await state()).producer).toBe(1);
  const admitted = await firstAdmission();
  expect(admitted.command).toMatchObject({
    kind: 'agent',
    agentName: 'serviceExpiry',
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
            id: 'cmd_invalid_offer',
            ...override,
          },
        })
      ).result,
    ).toMatchObject({ _tag: 'Failure', failure: { code } });
  }
  expect(await alarm()).toBe(true);
  expect((await state()).producer).toBe(1);
}, 20000);

it('completes Agent wake delivery through ServiceChain and the addressed owner release', async () => {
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
        agentName: 'serviceExpiry',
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
}, 20000);

it('bounds pending Agent publications and resumes the offered page after Chain recovery', async () => {
  const key = {
    systemId: getInstanceSystemId(),
    serviceName: 'agentReservations',
    serviceVersion: 1,
    agentName: 'serviceExpiry',
    agentVersion: 1,
  };
  const repo = env.SERVICE_AGENT_VERSION_REPO.getByName(
    Effect.runSync(serviceAgentVersionRepoNameUtils.makeName(key)),
  );
  expect((await repo.awaitStartup()).result._tag).toBe('Success');
  await repo.onAlarm();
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
      kind: 'system',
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
    await sourceHistory.onAlarm();
    await repo.onAlarm();
    expect(
      (await runInDurableObject(repo, instance => instance.getNodeSnapshot()))
        .result,
    ).toMatchObject({
      _tag: 'Success',
      success: { serviceIndex: 65 },
    });
    expect(
      await runInDurableObject(repo, ({ db, schema }) =>
        db.select().from(schema.exposedCommandOutbox).all(),
      ),
    ).toEqual([]);
    const history = env.SERVICE_AGENT_VERSION_CHAIN.getByName(
      Effect.runSync(serviceAgentVersionChainNameUtils.makeName(key)),
    );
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

it('waits for a published owner cancellation before firing a due wake', async () => {
  await change('arv_1', now + 1000);
  await initialize();
  const publish = vi
    .spyOn(ServiceAgentVersionChain.prototype, 'appendExposedCommands')
    .mockRejectedValue(new Error('Selected changes delayed'));
  await change('arv_1', now + 1000, 'delete');
  const owner = await Effect.runPromise(
    getServiceVersionChain({ key: ownerKey }),
  );
  expect(
    (await owner.getEvaluatedCommandPage({ afterIndex: 0, maxIndex: 0 }))
      .result,
  ).toMatchObject({ _tag: 'Success', success: { lastIndex: 2 } });
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  expect(await alarm()).toBe(false);
  expect((await state()).producer).toBe(0);
  expect((await state()).wakes).toHaveLength(1);
  publish.mockRestore();
  await finishScheduledInitialization();
  expect((await state()).wakes).toEqual([]);
  expect((await state()).producer).toBe(0);
}, 20000);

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
  await change('arv_1', now + 1000);
  await initialize();
  vi.mocked(Date.now).mockReturnValue(now + 1000);
  await runInDurableObject(node(), ({ db }) =>
    db.run(
      sql`CREATE TRIGGER prevent_wake_delete BEFORE DELETE ON pendingAgentWakes BEGIN SELECT RAISE(ABORT, 'commit failed'); END`,
    ),
  );
  expect(await alarm()).toBe(false);
  expect((await state()).wakes.map(wake => wake.resourceId)).toEqual(['arv_1']);
  expect((await state()).producer).toBe(0);
  await runInDurableObject(node(), ({ db }) =>
    db.run(sql`DROP TRIGGER prevent_wake_delete`),
  );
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
  await finishScheduledInitialization();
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
  expect(installed.pending).toMatchObject([{ id: offered.command.id }]);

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
      id: offered.command.id,
      pushIndex: 1,
      agentVersion: frozen.initialization!.agentVersion,
    },
  ]);

  expect(frozen.predictions).toMatchObject([
    { id: offered.command.id, pushIndex: 1 },
  ]);
  await evictDurableObject(node());
  expect(await state()).toEqual(frozen);
  publication.mockRestore();

  // Publication can arrive after the Chain committed admission but before the Node heard its reply.
  expect((await awaitOwnerCommandResult(2)).result._tag).toBe('Success');
  expect(await alarm()).toBe(false);
  expect((await state()).predictions).toEqual([]);
  expect((await state()).pending).toEqual(frozen.pending);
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
    success: { id: offered.command.id },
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
    const registry = system.serviceAgents.agentReservations;
    const declaration = registry.serviceExpiry;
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
          ? [expect.stringContaining('serviceExpiry')]
          : [],
      });
      if (registry.serviceExpiry && !selector.fail) {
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
        Reflect.deleteProperty(registry, 'serviceExpiry');
      } else {
        Reflect.set(declaration, 'active', 2);
        Reflect.deleteProperty(declaration.releases, 1);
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
        expect(
          await runInDurableObject(node(), (_, ctx) => ctx.storage.getAlarm()),
        ).toBeNull();
        await evictDurableObject(node());
        expect(await alarm()).toBe(true);
        expect(await readRootInputs<IAdmission>('admission')).toEqual([]);
        Reflect.set(declaration, 'active', 2);
        Reflect.set(registry, 'serviceExpiry', declaration);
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
          id: transition === 'remove' ? old.command.id : 'cmd_agent_2',
        },
      });
      await clearRootInputs('admission');
      vi.mocked(Date.now).mockReturnValue(now + 10000);
      expect(await alarm()).toBe(true);
      const fresh = await firstAdmission();
      expect(fresh).toMatchObject({ pushIndex: 1 });
      expect(fresh.command.agentVersion).toBe(2);
      for (const active of [true, false]) {
        expect(
          (
            await source()[
              active ? 'activateAgentVersion' : 'retireAgentVersion'
            ]({
              agentName: 'serviceExpiry',
              agentVersion: 1,
            })
          ).result._tag,
        ).toBe(active ? 'Failure' : 'Success');
      }
      expect(
        (
          await source().activateAgentVersion({
            agentName: 'serviceExpiry',
            agentVersion: 2,
          })
        ).result._tag,
      ).toBe('Success');
      expect(
        (await source().admitFromServiceAgentNode(fresh)).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { agentVersion: 2, acknowledgedPushIndex: 1 },
      });
      expect((await state()).pending).toEqual([]);
    } finally {
      Reflect.set(registry, 'serviceExpiry', declaration);
      Reflect.set(declaration.releases, 1, agent);
      Reflect.set(declaration, 'active', 1);
    }
  },
  20000,
);

it.each(['activate', 'remove'] as const)(
  'preserves the exact accepted grant until the Chain can %s the replacement',
  async action => {
    const registry = system.serviceAgents.agentReservations;
    const declaration = registry.serviceExpiry;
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
        agentName: 'serviceExpiry',
      },
      pushIndex: 1,
      command: {
        kind: 'agent',
        id: 'cmd_before_switch',
        agentName: 'serviceExpiry',
        agentVersion: 1,
        serviceName: ownerKey.serviceName,
        serviceVersion: 1,
        contractVersion: 1,
        commandName: 'expireServiceReservation',
        payload: JSON.stringify({ reservationId: 'arv_1' }),
      },
    };
    await initialize();
    Reflect.set(declaration, 'active', 2);
    Reflect.deleteProperty(declaration.releases, 1);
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
        expect(
          (
            await source().admitFromServiceAgentNode({
              ...old,
              command: {
                ...old.command,
                commandName: 'changeServiceReservation',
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
      if (action === 'remove') {
        Reflect.deleteProperty(registry, 'serviceExpiry');
        await accept();
        expect((await catalog.initialize()).result).toMatchObject({
          _tag: 'Success',
          success: [],
        });
        expect(
          (
            await source().activateAgentVersion({
              agentName: 'serviceExpiry',
              agentVersion: 2,
            })
          ).result._tag,
        ).toBe('Failure');
        expect(
          (await source().admitFromServiceAgentNode(old)).result._tag,
        ).toBe('Failure');
        return;
      }
      const fault = rootControl + 'lose-activation-reply';
      await env.BUCKET.put(fault, '');
      expect(await interrupted()).toBe(true);
      expect((await state()).initialization?.status).toBe('initializing');
      expect((await state()).wakes).toEqual([]);
      const first = {
        ...old,
        command: {
          ...old.command,
          agentVersion: 2,
          id: 'cmd_after_switch' as const,
        },
      };
      expect(
        (await source().admitFromServiceAgentNode(first)).result._tag,
      ).toBe('Success');
      for (const pushIndex of [1, 2]) {
        expect(
          (await source().admitFromServiceAgentNode({ ...old, pushIndex }))
            .result._tag,
        ).toBe('Failure');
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
      const second = {
        ...first,
        pushIndex: 2,
        command: { ...first.command, id: 'cmd_second_push' as const },
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(
          (await source().admitFromServiceAgentNode(second)).result,
        ).toMatchObject({
          _tag: 'Success',
          success: { acknowledgedPushIndex: 2 },
        });
      }
      for (const [index, id] of [
        old.command.id,
        first.command.id,
        second.command.id,
      ].entries()) {
        expect(
          (await source().getServiceCommand({ serviceIndex: index + 1 }))
            .result,
        ).toMatchObject({ _tag: 'Success', success: { id } });
      }
      expect(
        (await source().getServiceCommand({ serviceIndex: 4 })).result,
      ).toMatchObject({ _tag: 'Success', success: null });
    } finally {
      Reflect.set(registry, 'serviceExpiry', declaration);
      Reflect.set(declaration.releases, 1, agent);
      Reflect.set(declaration, 'active', 1);
    }
  },
  20000,
);
