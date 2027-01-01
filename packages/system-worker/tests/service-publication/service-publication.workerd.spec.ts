import { upgradeService } from '@zerospin/core/service/make/makeService';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData } from '@zerospin/core/system/types';
import { emptyTelemetryBatch, type IRpcEnvelope } from '@zerospin/logger';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, expect, vi } from 'vitest';

import { admitRecordedCommandFromServiceChain } from '../../src/commandOperations/admitRecordedCommand.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { ServiceVersionArchive } from '../../src/ServiceVersionArchive/ServiceVersionArchive.ts';
import { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
import { serviceVersionChainNameUtils } from '../../src/ServiceVersionChain/serviceVersionChainName.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
import {
  configureServingSystemSpec,
  listPinnedOwnerReleases,
  readServingSystemSpec,
} from '../../src/workerConfiguration/workerConfiguration.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';
import { testIn } from '../workerdProject.ts';

import { reservationEvaluations } from './createReservationV1.ts';
import { createReservationV2 } from './createReservationV2.ts';
import { reservationsV1 } from './reservationsV1.ts';
import { pinnedOlderConfig, system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      CUTOVER_SERVICE_VERSION_CHAIN: Env['SERVICE_VERSION_CHAIN'];
    }
  }
}

const it = testIn('service-publication');
const testV1 = testIn('service-publication-v1');

afterEach(async () => {
  delete env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
  vi.restoreAllMocks();
  reservationEvaluations.length = 0;
  await reset();
});

const spec = makeSystemSpec({ system });
const older = makeSystemSpec({ system: pinnedOlderConfig().system });
const reservationCommand = {
  commandName: 'createReservation',
  serviceName: 'reservations',
  serviceVersion: 1,
  contractVersion: 1,
  origin: 'direct',
} as const;

function openService() {
  const systemId = getInstanceSystemId();
  const key = { systemId, serviceName: 'reservations' };
  const source = env.SERVICE_CHAIN.getByName(`sc_${systemId}/reservations`);
  async function rows(tableName: string) {
    const { result }: IRpcEnvelope<IRepoTableData> =
      await source.getRepoTableRows({ tableName });
    if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
    return result.success.rows;
  }
  return {
    key,
    source,
    rows,
    subscriber: async () =>
      (await rows('replaySubscribers')).find(row => row.serviceVersion === 2),
    openRepo: (serviceVersion: number) =>
      Effect.runPromise(
        getServiceVersionRepo({ key: { ...key, serviceVersion } }),
      ),
    compactedThrough: async () =>
      (await rows('finalizedPosition'))[0]?.compactedThroughIndex,
  };
}

testV1(
  'retries a lost publication reply after ServiceVersionRepo eviction without evaluating again',
  async () => {
    const catalog = env.SYSTEM_REPO.getByName('system');
    const registration = await catalog.registerSystemSpec({ spec });
    expect(registration.result._tag).toBe('Success');
    expect((await catalog.initialize()).result._tag).toBe('Success');

    const { key, source, rows, compactedThrough } = openService();
    const name = `${key.systemId}/reservations/1`;
    const repo = env.SERVICE_VERSION_REPO.getByName(`svr_${name}`);
    const history = env.SERVICE_VERSION_CHAIN.getByName(`svc_${name}`);
    const materialization = () =>
      runInDurableObject(repo, ({ db, schema }) => ({
        resources: db.select().from(reservation.drizzleSchema).all(),
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.serviceVersionChainOutbox).all(),
      }));
    const archive = env.SERVICE_VERSION_ARCHIVE.getByName(`sva_${name}/1`);
    const archived = () =>
      runInDurableObject(archive, ({ db, schema }) =>
        db.select().from(schema.commands).all(),
      );
    // Lose the Chain reply only after both the Archive and published head commit.
    const append = ServiceVersionChain.prototype.appendEvaluatedCommands;
    let lostReplies = 0;
    const publication = vi
      .spyOn(ServiceVersionChain.prototype, 'appendEvaluatedCommands')
      .mockImplementation(async function (this: ServiceVersionChain, props) {
        const reply = await append.call(this, props);
        if (reply.result._tag === 'Failure') return reply;
        lostReplies++;
        throw new Error('Lost publication reply after durable commit');
      });
    let archiveFault: 'before commit' | 'after commit' | null = 'before commit';
    let lostArchiveReplies = 0;
    const sent: number[][] = [];
    const appendArchive =
      ServiceVersionArchive.prototype.appendEvaluatedCommands;
    vi.spyOn(
      ServiceVersionArchive.prototype,
      'appendEvaluatedCommands',
    ).mockImplementation(async function (this: ServiceVersionArchive, props) {
      if (this.key.serviceVersion !== 1) return appendArchive.call(this, props);
      sent.push(props.commands.map(command => command.serviceIndex));
      if (archiveFault === 'before commit') {
        throw new Error('Archive unavailable');
      }
      const reply = await appendArchive.call(this, props);
      if (archiveFault === 'after commit' && reply.result._tag === 'Success') {
        lostArchiveReplies += 1;
        throw new Error('Lost Archive reply after durable commit');
      }
      return reply;
    });

    const position = { serviceIndex: 1 };
    const command = {
      commandName: reservationCommand.commandName,
      contractVersion: reservationCommand.contractVersion,
      serviceName: reservationCommand.serviceName,
      serviceVersion: reservationCommand.serviceVersion,
      payload: JSON.stringify({ reservationId: 'rsv_one', expiresAt: 60_000 }),
    };
    const delivery = {
      source: key,
      position: { sourceIndex: 1, operationIndex: 4 },
      command,
    };
    const admission = (await source.admitFromServiceChain(delivery)).result;
    if (admission._tag === 'Failure') expect.fail(admission.failure.message);
    if ('_tag' in admission.success) expect.fail(admission.success.diagnostic);
    const id = admission.success.id;
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(repo);
    await expect.poll(() => sent.length).toBeGreaterThan(0);
    expect((await history.getEvaluatedCommand(position)).result).toEqual({
      _tag: 'Success',
      success: null,
    });
    expect(await compactedThrough()).toBe(0);
    expect(lostReplies).toBe(0);

    const original = (await source.executeCommand(position)).result;
    expect(original).toMatchObject({
      _tag: 'Success',
      success: { id, serviceIndex: 1, operations: [expect.any(Object)] },
    });
    expect((await repo.readEvaluatedCommand(position)).result).toEqual(
      original,
    );
    const malformed = { ...position, unexpected: true };
    expect((await repo.readEvaluatedCommand(malformed)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-execution-index-invalid' },
    });
    const pending = await materialization();
    expect(pending).toMatchObject({
      resources: [{ id: 'rsv_one', expiresAt: 60_000 }],
      head: [position],
      outbox: [{ id, serviceIndex: 1, serviceVersion: 1 }],
    });
    // The Archive is still unavailable. Recover the committed evaluation from
    // the cold VersionRepo before retrying publication.
    await evictDurableObject(repo);
    const startup = vi.spyOn(ServiceVersionRepo.prototype, 'onRepoStartup');
    expect((await source.executeCommand(position)).result).toEqual(original);
    expect((await repo.readEvaluatedCommand(position)).result).toEqual(
      original,
    );
    expect((await history.getEvaluatedCommand(position)).result).toEqual({
      _tag: 'Success',
      success: null,
    });
    expect(reservationEvaluations).toEqual(['rsv_one']);
    expect(startup).not.toHaveBeenCalled();
    startup.mockRestore();
    expect(await materialization()).toEqual(pending);
    archiveFault = 'after commit';
    await evictDurableObject(repo);
    await runDurableObjectAlarm(repo);
    await expect.poll(() => lostArchiveReplies).toBeGreaterThan(0);
    expect(await archived()).toEqual(pending.outbox);
    expect((await history.getEvaluatedCommand(position)).result).toEqual({
      _tag: 'Success',
      success: null,
    });
    expect(await materialization()).toEqual(pending);
    expect(await compactedThrough()).toBe(0);
    expect(lostReplies).toBe(0);

    archiveFault = null;
    await evictDurableObject(history);
    await evictDurableObject(archive);
    await evictDurableObject(repo);
    await runDurableObjectAlarm(repo);
    await expect.poll(() => lostReplies).toBeGreaterThan(0);
    expect(await archived()).toEqual(pending.outbox);
    expect(await materialization()).toEqual(pending);
    expect(sent.every(page => page.length === 1 && page[0] === 1)).toBe(true);
    expect(reservationEvaluations).toEqual(['rsv_one']);
    const retainedCommand = (await history.getEvaluatedCommand(position))
      .result;
    expect(retainedCommand).toEqual(original);
    expect(retainedCommand).toMatchObject({
      _tag: 'Success',
      success: { id, serviceIndex: 1 },
    });
    expect(await compactedThrough()).toBe(0);

    // 2. The outbox survives eviction until publication is acknowledged.
    publication.mockRestore();
    await evictDurableObject(repo);
    await runDurableObjectAlarm(repo);
    await expect.poll(materialization).toEqual({ ...pending, outbox: [] });
    expect(await archived()).toEqual(pending.outbox);
    expect(reservationEvaluations).toEqual(['rsv_one']);
    await expect
      .poll(
        async () => {
          await source.onAlarm();
          return compactedThrough();
        },
        { timeout: 4_000 },
      )
      .toBe(1);
    // 3. Compaction forces retries to consult published history.
    const admissionState = async () => ({
      progress: await rows('admissionPosition'),
      mapping: await rows('recordedCommandCheckpoints'),
    });
    const compacted = await admissionState();
    await evictDurableObject(source);
    const recovered = (await source.getServiceCommand(position)).result;
    expect(recovered).toMatchObject({
      _tag: 'Success',
      success: {
        id,
        outcome: {
          _tag: 'Success',
          success: null,
          finalizedAt: expect.any(Date),
        },
      },
    });
    if (retainedCommand._tag === 'Failure' || !retainedCommand.success) {
      expect.fail('Expected the published Service command');
    }
    expect(recovered).toMatchObject({
      success: { outcome: retainedCommand.success.outcome },
    });
    expect((await source.executeCommand(position)).result).toEqual(original);
    expect(compacted.mapping).toEqual([
      {
        source: JSON.stringify([key.systemId, key.serviceName]),
        ...delivery.position,
        destinationIndex: 1,
      },
    ]);
    vi.spyOn(
      ServiceVersionChain.prototype,
      'getEvaluatedCommand',
    ).mockResolvedValueOnce({
      result: { _tag: 'Success', success: null },
      telemetry: emptyTelemetryBatch(),
    });
    expect((await source.admitFromServiceChain(delivery)).result).toMatchObject(
      {
        _tag: 'Failure',
        failure: { code: 'service-finalized-history-missing' },
      },
    );
    expect(await admissionState()).toEqual(compacted);
    expect((await source.admitFromServiceChain(delivery)).result).toEqual(
      admission,
    );
    for (const [field, change] of [
      ['Service name', { serviceName: 'other' }],
      ['Service version', { serviceVersion: 2 }],
      ['contract name', { commandName: 'other' }],
      ['contract version', { contractVersion: 2 }],
      ['encoded payload', { payload: command.payload + ' ' }],
    ] as const) {
      const { result } = await source.admitFromServiceChain({
        ...delivery,
        command: { ...command, ...change },
      });
      expect(result, field).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'service-recorded-command-conflict' },
      });
      expect(await admissionState(), field).toEqual(compacted);
    }
    expect((await source.getServiceCommand(position)).result).toMatchObject({
      _tag: 'Success',
      success: { id, serviceIndex: 1 },
    });

    expect((await history.getEvaluatedCommand(position)).result).toEqual(
      retainedCommand,
    );
    expect(reservationEvaluations).toEqual(['rsv_one']);
  },
  20_000,
);

testV1(
  'refuses the prior physical ServiceVersionChain layout without writing',
  async () => {
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    expect((await catalog.initialize()).result._tag).toBe('Success');
    const { key } = openService();
    const name = Effect.runSync(
      serviceVersionChainNameUtils.makeName({ ...key, serviceVersion: 1 }),
    );
    const history = env.SERVICE_VERSION_CHAIN.getByName(name);
    expect((await history.getInputCheckpoint()).result._tag).toBe('Success');
    const compatible = await catalog.preflightDeployment(spec);
    expect(compatible.result._tag).toBe('Success');
    await runInDurableObject(history, (_, { storage }) => {
      storage.sql.exec(
        'CREATE TABLE commands (serviceIndex INTEGER PRIMARY KEY)',
      );
      storage.sql.exec(
        'CREATE TABLE archiveFanoutSubscribers (singletonId INTEGER PRIMARY KEY, acknowledgedServiceIndex INTEGER NOT NULL)',
      );
      storage.sql.exec('INSERT INTO commands VALUES (1)');
      storage.sql.exec('INSERT INTO archiveFanoutSubscribers VALUES (1, 0)');
    });
    const state = () =>
      runInDurableObject(history, (_, { storage }) => ({
        schema: storage.sql
          .exec('SELECT sql FROM sqlite_schema ORDER BY name')
          .toArray(),
        head: storage.sql.exec('SELECT * FROM historyHead').toArray(),
        writes: storage.sql.exec('SELECT total_changes()').one(),
      }));
    const before = await state();
    expect((await catalog.preflightDeployment(spec)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-worker-storage-layout-incompatible' },
    });
    expect(await state()).toEqual(before);
  },
);

it('refuses a prior ServiceVersionChain registration without writing', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const active = readServingSystemSpec();
  if (active === undefined) expect.fail('Expected the stable System Worker');
  expect((await catalog.registerSystemSpec({ spec: active })).result._tag).toBe(
    'Success',
  );
  const { key } = openService();
  const name = Effect.runSync(
    serviceVersionChainNameUtils.makeName({ ...key, serviceVersion: 2 }),
  );
  const history = env.CUTOVER_SERVICE_VERSION_CHAIN.getByName(name);
  expect((await history.getInputCheckpoint()).result._tag).toBe('Success');
  await runInDurableObject(catalog, async (instance, { storage }) => {
    const registration = storage.sql
      .exec<{ tableNames: string }>(
        'SELECT tableNames FROM repos WHERE repoName = ?',
        name,
      )
      .one();
    const tableNames = [
      ...JSON.parse(registration.tableNames),
      'commands',
      'archiveFanoutSubscribers',
    ];
    storage.sql.exec(
      'UPDATE repos SET tableNames = ? WHERE repoName = ?',
      JSON.stringify(tableNames),
      name,
    );
    const state = () => ({
      registrations: storage.sql
        .exec('SELECT * FROM repos ORDER BY repoName')
        .toArray(),
      accepted: storage.sql
        .exec('SELECT * FROM acceptedSystemSpecs ORDER BY hash')
        .toArray(),
      writes: storage.sql.exec('SELECT total_changes()').one(),
    });
    const before = state();
    expect((await instance.preflightDeployment(active)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-worker-storage-layout-incompatible' },
    });
    expect(state()).toEqual(before);
  });
});

it('refuses to change a retained branch into a rebuild without changing catalog or history', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  expect((await catalog.registerSystemSpec({ spec: older })).result._tag).toBe(
    'Success',
  );
  expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  expect((await catalog.initialize()).result._tag).toBe('Success');
  const rebuilt = upgradeService({
    version: 2,
    rebuildFrom: reservationsV1,
    contracts: { createReservation: createReservationV2 },
  });
  const candidate = makeSystemSpec({
    system: makeSystem({
      ...system,
      services: {
        reservations: { releases: { 1: reservationsV1, 2: rebuilt } },
      },
    }),
  });
  const { source, rows } = openService();
  const command = {
    ...reservationCommand,
    payload: JSON.stringify({
      reservationId: 'rsv_incumbent',
      expiresAt: 60_000,
    }),
  };
  expect((await source.executeDirectCommand({ command })).result._tag).toBe(
    'Success',
  );
  const position = { serviceIndex: 1 };
  const before = (await source.executeCommand(position)).result;
  expect(before).toMatchObject({ success: { serviceIndex: 1 } });

  await runInDurableObject(catalog, async (instance, { storage }) => {
    const catalogState = () => ({
      accepted: instance.db
        .select()
        .from(instance.schema.acceptedSystemSpecs)
        .orderBy(instance.schema.acceptedSystemSpecs.hash)
        .all(),
      registrations: instance.db
        .select()
        .from(instance.schema.repos)
        .orderBy(instance.schema.repos.repoName)
        .all(),
      writes: storage.sql.exec('SELECT total_changes()').one(),
    });
    const state = catalogState();
    expect(
      (await instance.preflightDeployment(candidate)).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'system-spec-version-mismatch' },
    });
    expect(catalogState()).toEqual(state);
  });
  expect((await source.executeCommand(position)).result).toEqual(before);
  expect(await rows('replaySubscribers')).toContainEqual(
    expect.objectContaining({ serviceVersion: 2, listed: true }),
  );
});

function select(spec: typeof older) {
  env.ZEROSPIN_SYSTEM_SPEC_HASH = spec.hash;
  configureServingSystemSpec(
    JSON.stringify({ spec, ownerReleases: listPinnedOwnerReleases() }),
  );
}

it('returns the original recorded result when V2 evaluates the same position differently', async () => {
  const { key, source, openRepo } = openService();
  const catalog = env.SYSTEM_REPO.getByName('system');
  const active = readServingSystemSpec();
  if (active === undefined) expect.fail('Missing active SystemSpec');
  try {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    expect(
      (await catalog.registerSystemSpec({ spec: active })).result._tag,
    ).toBe('Success');
    select(older);
    expect(
      (await catalog.registerSystemSpec({ spec: older })).result._tag,
    ).toBe('Success');
    clock.mockRestore();
    expect((await catalog.initialize()).result._tag).toBe('Success');
    select(active);
    expect(
      (await catalog.registerSystemSpec({ spec: active })).result._tag,
    ).toBe('Success');
    expect(
      (
        await source.enrollServiceReleases({
          attemptId: crypto.randomUUID(),
          acceptanceOrder: 10,
          catalogOrder: 1,
          releases: [{ version: 1 }, { version: 2, branchFrom: 1 }],
        })
      ).result._tag,
    ).toBe('Success');
    const child = await openRepo(2);
    expect((await child.awaitStartup()).result._tag).toBe('Success');
    const delivery = {
      source: key,
      delivery: {
        sourceIndex: 1,
        operationIndex: 0,
        command: {
          type: 'service',
          command: {
            serviceName: key.serviceName,
            serviceVersion: 1,
            commandName: 'createReservation',
            contractVersion: 1,
            payload: JSON.stringify({
              expiresAt: 60_000,
              reservationId: 'rsv_recorded',
            }),
          },
        },
      },
    } as const;
    const settled = await Effect.runPromise(
      admitRecordedCommandFromServiceChain(delivery),
    );
    expect(settled).toMatchObject({
      destinationIndex: 1,
      outcome: { _tag: 'Success', success: null },
    });
    const position = { serviceIndex: 1 };
    const original = (await source.executeCommand(position)).result;
    expect(original).toMatchObject({
      _tag: 'Success',
      success: {
        serviceVersion: 1,
        outcome: { _tag: 'Success', success: null },
      },
    });

    expect(
      (await child.catchupCommands(position.serviceIndex)).result._tag,
    ).toBe('Success');
    const replay = await child.readEvaluatedCommand(position);
    expect(replay.result).toMatchObject({
      success: { outcome: { _tag: 'Success', success: 'evaluated-by-v2' } },
    });
    expect((await source.executeCommand(position)).result).toEqual(original);
    expect(
      await Effect.runPromise(admitRecordedCommandFromServiceChain(delivery)),
    ).toEqual(settled);
  } finally {
    select(active);
  }
});

// 1. Compact V1. 2. Omit V2. 3. Recover import. 4. Relist V2. 5. Retry the inherited checkpoint.
it('restores the branch predecessor through enrollment and evaluates the next command on the child release', async () => {
  const { key, source, rows, compactedThrough, subscriber, openRepo } =
    openService();
  const catalog = env.SYSTEM_REPO.getByName('system');
  const current = readServingSystemSpec();
  if (current === undefined) expect.fail('Expected the stable System Worker');
  const first = { reservationId: 'rsv_branch_1', expiresAt: 60_000 };
  try {
    // 1. Register both releases, start V1 and compact its first command.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    expect(
      (await catalog.registerSystemSpec({ spec: current })).result._tag,
    ).toBe('Success');
    select(older);
    expect(
      (await catalog.registerSystemSpec({ spec: older })).result._tag,
    ).toBe('Success');
    clock.mockRestore();
    expect((await catalog.initialize()).result._tag).toBe('Success');
    const initial = await source.executeDirectCommand({
      command: { ...reservationCommand, payload: JSON.stringify(first) },
    });
    const originalResult = { _tag: 'Success', success: null };
    expect(initial.result).toMatchObject({
      success: originalResult,
    });
    await expect
      .poll(async () => {
        await source.onAlarm();
        return compactedThrough();
      })
      .toBe(1);
    // 2. Keep the branch floor through omission before the alarm can import it.
    const paused = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    select(current);
    expect(
      (await catalog.registerSystemSpec({ spec: current })).result._tag,
    ).toBe('Success');
    const enrollment = {
      attemptId: crypto.randomUUID(),
      acceptanceOrder: 10,
      catalogOrder: 1,
    };
    const selection = {
      ...enrollment,
      releases: [{ version: 1 }, { version: 2, branchFrom: 1 }],
    };
    expect(
      (await source.enrollServiceReleases(selection)).result,
    ).toMatchObject({
      _tag: 'Success',
      success: enrollment,
    });
    expect(await subscriber()).toMatchObject({
      listed: true,
      pendingBranchFloor: 1,
    });
    // An earlier acceptance can commit its catalog after a newer deployment failed readiness.
    const omission = {
      acceptanceOrder: 9,
      catalogOrder: 2,
      attemptId: crypto.randomUUID(),
      releases: [{ version: 1 }],
    };
    const applied = (await source.enrollServiceReleases(omission)).result;
    expect(applied).toMatchObject({
      success: { acceptanceOrder: 9, catalogOrder: 2 },
    });
    expect((await source.enrollServiceReleases(omission)).result).toEqual(
      applied,
    );
    const omitted = await rows('replaySubscribers');
    for (const [field, change] of [
      ['membership', { releases: [] }],
      ['acceptance order', { acceptanceOrder: 10 }],
      ['deployment attempt', { attemptId: crypto.randomUUID() }],
    ] as const) {
      const { result } = await source.enrollServiceReleases({
        ...omission,
        ...change,
      });
      expect(result, field).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'service-replay-enrollment-failed' },
      });
      expect(await rows('replaySubscribers'), field).toEqual(omitted);
    }
    expect((await source.enrollServiceReleases(selection)).result).toEqual(
      applied,
    );
    // 3. Reopen with both executables and lose the import acknowledgement.
    await evictDurableObject(source);
    expect((await source.awaitStartup()).result._tag).toBe('Success');
    expect(await subscriber()).toMatchObject({
      listed: false,
      pendingBranchFloor: 1,
    });
    for (const [boundary, caughtUpThrough] of [
      ['below compacted floor', 0],
      ['above admission', 2],
    ] as const) {
      const { result } = await source.acknowledgeServiceBranch({
        serviceVersion: 2,
        caughtUpThrough,
      });
      expect(result, boundary).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'service-branch-checkpoint-out-of-range' },
      });
      expect(await rows('replaySubscribers'), boundary).toEqual(omitted);
    }
    const acknowledge = ServiceChain.prototype.acknowledgeServiceBranch;
    let lostAcknowledgement = false;
    vi.spyOn(
      ServiceChain.prototype,
      'acknowledgeServiceBranch',
    ).mockImplementation(async function (this: ServiceChain, props) {
      const reply = await acknowledge.call(this, props);
      if (!lostAcknowledgement && reply.result._tag === 'Success') {
        lostAcknowledgement = true;
        throw new Error('Lost branch acknowledgement after durable commit');
      }
      return reply;
    });
    paused.mockRestore();
    expect(await runDurableObjectAlarm(source)).toBe(true);
    await expect
      .poll(
        async () => {
          const child = await openRepo(2);
          return (await child.awaitStartup()).result._tag;
        },
        { timeout: 5000 },
      )
      .toBe('Success');
    const child = await openRepo(2);
    expect(lostAcknowledgement).toBe(true);
    const original = await openRepo(1);
    const prefix = (await original.readPage(null, 1)).result;
    const resourceId = first.reservationId;
    expect(prefix).toMatchObject({
      success: {
        rows: [{ modelName: 'reservation', resourceId, deleted: false }],
        checkpoint: { caughtUpThrough: 1 },
      },
    });
    expect((await child.readPage(null, 1)).result).toEqual(prefix);
    const position = { serviceIndex: 1 };
    const originalCommand = (await original.readEvaluatedCommand(position))
      .result;
    expect(originalCommand).toMatchObject({
      success: {
        outcome: { ...originalResult, finalizedAt: expect.any(Date) },
        operations: [{ resourceId, operationName: 'create' }],
        dispositionChainHash: expect.stringMatching(/^[0-9a-f]{64}$/u),
      },
    });
    expect((await child.readEvaluatedCommand(position)).result).toEqual(
      originalCommand,
    );
    expect(await subscriber()).toMatchObject({
      listed: false,
      pendingBranchFloor: null,
      acknowledgedServiceIndex: 1,
    });
    // 4. Only relisting permits V2 to evaluate the suffix.
    const second = await source.executeDirectCommand({
      command: {
        ...reservationCommand,
        payload: JSON.stringify({ ...first, reservationId: 'rsv_branch_2' }),
      },
    });
    expect(second.result).toMatchObject({
      success: originalResult,
    });
    await source.onAlarm();
    expect(await subscriber()).toMatchObject({
      listed: false,
      acknowledgedServiceIndex: 1,
    });
    const relisted = await source.enrollServiceReleases({
      ...selection,
      attemptId: crypto.randomUUID(),
      acceptanceOrder: 12,
      catalogOrder: 3,
    });
    expect(relisted.result._tag).toBe('Success');
    expect((await child.catchupCommands(2)).result._tag).toBe('Success');
    const replayed = await child.readEvaluatedCommand({ serviceIndex: 2 });
    const childResult = { _tag: 'Success', success: 'evaluated-by-v2' };
    expect(replayed.result).toMatchObject({
      _tag: 'Success',
      success: { outcome: childResult },
    });
    const history = env.CUTOVER_SERVICE_VERSION_CHAIN.getByName(
      Effect.runSync(
        serviceVersionChainNameUtils.makeName({ ...key, serviceVersion: 2 }),
      ),
    );
    await expect
      .poll(async () => (await history.getInputCheckpoint()).result)
      .toMatchObject({
        _tag: 'Success',
        success: { serviceIndex: 2 },
      });
    const { result } = await history.getEvaluatedCommandPage({
      afterIndex: 0,
      maxIndex: 2,
    });
    if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
    const [inherited] = result.success.rows;
    if (!inherited) expect.fail('Missing predecessor command');
    const request = {
      ...key,
      serviceIndex: 1,
      commandId: inherited.id,
      receivingServiceVersion: 2,
    };
    const prepared = await source.prepareServiceReplayInput(request);
    expect(prepared.result).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Prepared', sourcePayload: first },
    });
    expect(result.success).toMatchObject({
      rows: [{ serviceIndex: 1 }],
      lastIndex: 2,
    });
    const suffix = await history.getEvaluatedCommandPage({
      afterIndex: 1,
      maxIndex: 2,
    });
    expect(suffix.result).toMatchObject({
      success: { rows: [{ serviceIndex: 2 }], lastIndex: 2 },
    });
    const { result: archives }: IRpcEnvelope<IRepoTableData> =
      await history.getRepoTableRows({ tableName: 'archives' });
    expect(archives).toMatchObject({
      _tag: 'Success',
      success: { rows: [{ firstServiceIndex: 2 }] },
    });
    for (const [boundary, maxIndex] of [
      ['past inherited prefix', 2],
      ['reversed range', 0],
    ] as const) {
      const reply = await source.readPredecessorHistoryPage({
        serviceVersion: 2,
        afterIndex: 1,
        maxIndex,
      });
      expect(reply.result, boundary).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'service-branch-history-page-out-of-range' },
      });
      expect(reply.result, boundary).not.toHaveProperty('success');
    }
    await expect
      .poll(subscriber)
      .toMatchObject({ acknowledgedServiceIndex: 2 });
    // 5. Late acknowledgements and checkpoint retries must preserve the published suffix.
    const progress = await subscriber();
    const lateAck = await source.acknowledgeServiceBranch({
      serviceVersion: 2,
      caughtUpThrough: 2,
    });
    expect(lateAck.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-branch-checkpoint-mismatch' },
    });
    expect(await subscriber()).toEqual(progress);
    const acknowledgement = await source.acknowledgeServiceBranch({
      serviceVersion: 2,
      caughtUpThrough: 1,
    });
    expect(acknowledgement.result._tag).toBe('Success');
    expect(await subscriber()).toEqual(progress);
    const checkpoint = {
      caughtUpThrough: 1,
      dispositionChainHash: inherited.dispositionChainHash,
    };
    const tip = (await history.getInputCheckpoint()).result;
    for (const [field, change] of [
      ['inherited position', { caughtUpThrough: 2 }],
      ['disposition chain hash', { dispositionChainHash: '0'.repeat(64) }],
    ] as const) {
      const reply = await history.initializeBranchHistory({
        ...checkpoint,
        ...change,
      });
      expect(reply.result, field).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'service-branch-checkpoint-mismatch' },
      });
      expect((await history.getInputCheckpoint()).result, field).toEqual(tip);
    }
    expect(
      (await history.initializeBranchHistory(checkpoint)).result._tag,
    ).toBe('Success');
    expect((await history.getInputCheckpoint()).result).toEqual(tip);
    const fresh = await source.executeDirectCommand({
      command: {
        ...reservationCommand,
        serviceVersion: 2,
        contractVersion: 2,
        payload: JSON.stringify({ ...first, reservationId: 'rsv_branch_3' }),
      },
    });
    expect(fresh.result).toMatchObject({
      _tag: 'Success',
      success: childResult,
    });
  } finally {
    select(current);
  }
}, 20_000);

// 1. Serve V1. 2. Interrupt V2 enrollment and import. 3. Activate at the prefix. 4. Resume replay.
it('activates after the new branch imports its fixed startup prefix while later replay is held', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const owners = listPinnedOwnerReleases();
  const modules = owners.map(({ release }) => ({
    release,
    buildSha256: 'a'.repeat(64),
  }));
  const pins = owners.map(({ versionId }, i) => ({
    ...modules[i]!,
    installationId: crypto.randomUUID(),
    versionId,
    namespaceIds: { Repo: 'owner' },
  }));
  // 1. The warm Chain must take its membership from the hosted catalog.
  const credential = 'hosted-branch';
  env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY = credential;
  const paused = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
  await runInDurableObject(catalog, async (_, state) => {
    const { source, openRepo, subscriber } = openService();
    const repo = new SystemRepo(state, env);
    const deploy = (input: unknown) => repo.hostedDeployment(credential, input);
    const first = { attemptId: crypto.randomUUID(), acceptanceOrder: 1 };
    const next = { attemptId: crypto.randomUUID(), acceptanceOrder: 2 };
    await deploy({
      action: 'begin',
      ...first,
      expectedServingOrder: 0,
      expectedCatalogOrder: 0,
      spec: older,
      modules: modules.slice(0, 1),
    });
    const serving = await deploy({
      action: 'commit',
      ...first,
      pins: pins.slice(0, 1),
    });
    expect(serving).toMatchObject({ outcome: 'activated' });
    if (
      typeof serving !== 'object' ||
      serving === null ||
      !('servingDeploymentId' in serving) ||
      typeof serving.servingDeploymentId !== 'string'
    ) {
      throw new Error('Missing serving deployment');
    }
    const command = {
      ...reservationCommand,
      payload: JSON.stringify({
        reservationId: 'rsv_initial',
        expiresAt: 60_000,
      }),
    };
    expect(
      (await source.executeDirectCommand({ command })).result,
    ).toMatchObject({ _tag: 'Success' });
    // 2. V1 stays live across both retry windows.
    await deploy({
      action: 'begin',
      ...next,
      expectedServingOrder: 1,
      expectedCatalogOrder: 1,
      spec,
      modules,
    });
    const commit = { action: 'commit', ...next, pins };
    const pending = {
      servingDeploymentId: serving.servingDeploymentId,
      servingOrder: 1,
      servingAttemptId: first.attemptId,
    };
    const enroll = ServiceChain.prototype.enrollServiceReleases;
    vi.spyOn(
      ServiceChain.prototype,
      'enrollServiceReleases',
    ).mockImplementationOnce(async function (this: ServiceChain, request) {
      const applied = await enroll.call(this, request);
      expect(applied.result).toMatchObject({ success: next });
      throw new Error('lost committed enrollment reply');
    });
    await expect(deploy(commit)).rejects.toThrow(
      'lost committed enrollment reply',
    );
    expect(await deploy({ action: 'read' })).toMatchObject(pending);
    expect(await deploy({ action: 'receipt', ...next })).toEqual({
      status: 'pending',
    });
    expect(await subscriber()).toMatchObject({ listed: true });
    // End the first page at the resource. Losing the next request resets
    // the startup gate, so the reopened Repo must ask only for the checkpoint.
    const readPage = ServiceChain.prototype.readServiceBranchPage;
    const pages = vi
      .spyOn(ServiceChain.prototype, 'readServiceBranchPage')
      .mockImplementationOnce(async function (this: ServiceChain, request) {
        const reply = await readPage.call(this, request);
        if (reply.result._tag === 'Success') {
          reply.result.success.checkpoint = null;
        }
        return reply;
      })
      .mockRejectedValueOnce(new Error('interrupted branch import'));
    await expect(deploy(commit)).rejects.toThrow('interrupted branch import');

    expect(await deploy({ action: 'read' })).toMatchObject(pending);
    expect(await deploy({ action: 'receipt', ...next })).toEqual({
      status: 'pending',
    });
    // 3. Commit on V1 after V2 captures its startup boundary.
    await runInDurableObject(source, chain => {
      const replay = chain.replayCommandsFanout;
      const getPage = replay.getPage.bind(replay);
      const prototype: typeof replay = Object.getPrototypeOf(replay);
      vi.spyOn(prototype, 'getPage').mockImplementationOnce(async page => {
        const prefix = await getPage(page);
        expect(prefix.result).toMatchObject({ success: { lastIndex: 1 } });
        const payload = JSON.stringify({
          reservationId: 'rsv_later',
          expiresAt: 60_000,
        });
        const later = await chain.executeDirectCommand({
          command: { ...command, payload },
        });
        expect(later.result._tag).toBe('Success');
        const original = await openRepo(1);
        expect((await original.readPage(null, 2)).result).toMatchObject({
          success: { checkpoint: { caughtUpThrough: 2 } },
        });
        return prefix;
      });
    });
    expect(await deploy(commit)).toMatchObject({
      outcome: 'activated',
      servingOrder: 2,
    });
    const cursor = {
      lastIndex: 1,
      modelName: 'reservation',
      resourceId: 'rsv_initial',
    };
    expect(pages.mock.calls.map(([request]) => request.cursor)).toEqual([
      null,
      cursor,
      cursor,
    ]);
    expect(await subscriber()).toMatchObject({
      pendingBranchFloor: null,
      acknowledgedServiceIndex: 1,
    });
    const child = await openRepo(2);
    expect((await child.readPage(null, 1)).result).toMatchObject({
      success: {
        rows: [{ resourceId: 'rsv_initial' }],
        checkpoint: { caughtUpThrough: 1 },
      },
    });
    // 4. Replay the later command after activation.
    paused.mockRestore();
    expect(await runDurableObjectAlarm(source)).toBe(true);
    await expect
      .poll(async () => (await child.readPage(null, 2)).result)
      .toMatchObject({
        success: {
          rows: [{ resourceId: 'rsv_initial' }, { resourceId: 'rsv_later' }],
          checkpoint: { caughtUpThrough: 2 },
        },
      });
  });
});

it('applies a hosted Service inventory larger than SQLite’s bound parameter limit', async () => {
  const catalog = exports.SystemRepo.getByName('system');
  const registration = await catalog.registerSystemSpec({ spec });
  expect(registration.result._tag).toBe('Success');
  const { source, rows } = openService();
  const releases = Array.from({ length: 101 }, (_, i) => ({ version: i + 1 }));
  const { result } = await source.enrollServiceReleases({
    acceptanceOrder: 1,
    catalogOrder: 1,
    attemptId: crypto.randomUUID(),
    releases,
  });
  expect(result._tag).toBe('Success');
  expect(
    (await rows('replaySubscribers')).filter(row => row.listed),
  ).toHaveLength(releases.length);
});
