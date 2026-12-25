import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { makeZerospinError } from '@zerospin/error';
import { readPage } from '@zerospin/owner-release-worker/ServiceVersionRepo/readPage';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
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
import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest';

import {
  importBranchPage,
  readBranchImport,
} from '../../src/resourceBranch/importBranchPage.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import {
  advanceDispositionChainHash,
  genesisDispositionChainHash,
} from '../../src/serviceDispositionChainHash/serviceDispositionChainHash.ts';
import { ServiceVersionArchive } from '../../src/ServiceVersionArchive/ServiceVersionArchive.ts';
import { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
import {
  reservationWorkEvaluations,
  resetReservationWorkEvaluations,
} from '../declarations/contracts/performReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { itemV1 } from './itemV1.ts';
import { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      MATERIALIZATION_TEST_REPO: DurableObjectNamespace<ServiceVersionRepo>;
    }
  }
}

let repo: ReturnType<typeof env.MATERIALIZATION_TEST_REPO.getByName>;
let source: ReturnType<typeof env.SERVICE_CHAIN.getByName>;
let history: ReturnType<typeof env.SERVICE_VERSION_CHAIN.getByName>;
const work = {
  commandName: 'performReservationWork',
  contractVersion: 1,
  serviceName: 'reservations',
  serviceVersion: 1,
  kind: 'actor',
  actorName: 'system',
  actorVersion: 1,
  origin: 'system',
} as const;

beforeEach(async () => {
  resetReservationWorkEvaluations();
  await reset();
  const name = `${getInstanceSystemId()}/reservations`;
  source = env.SERVICE_CHAIN.getByName(`sc_${name}`);
  repo = env.MATERIALIZATION_TEST_REPO.getByName(`svr_${name}/1`);
  history = env.SERVICE_VERSION_CHAIN.getByName(`svc_${name}/1`);
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  const spec = makeSystemSpec({ system });
  expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
});
afterEach(() => vi.restoreAllMocks());

const empty = { resources: [], changes: [], head: [], outbox: [] };
const mismatch = {
  _tag: 'Failure',
  failure: { code: 'service-command-identity-mismatch' },
};
function readMaterialization() {
  return runInDurableObject(repo, ({ db, schema }) => ({
    resources: db.select().from(reservation.drizzleSchema).all(),
    head: db.select().from(schema.materializationHead).all(),
    changes: db.select().from(schema.resourceChangeIndex).all(),
    outbox: db.select().from(schema.serviceVersionChainOutbox).all(),
  }));
}

// 1. Abort publication staging. 2. Recover locally. 3. Recover from history.
it('rolls back a failed output insert and recovers the same command before and after publication', async () => {
  const unavailable = Effect.fail(makeZerospinError('publication-unavailable'));
  const publication = vi
    .spyOn(ServiceVersionChain.prototype, 'appendEvaluatedCommands')
    .mockResolvedValue(
      await Effect.runPromise(makeWorkerRpcEnvelope(unavailable)),
    );
  using subscriber = await repo.executeCommandSubscriber;
  // 1 — Pause automatic delivery before injecting the insert failure.
  vi.spyOn(
    ServiceVersionRepo.prototype,
    'executeCommandSubscriber',
    'get',
  ).mockImplementation(() => {
    throw new Error('Original delivery paused');
  });
  const payload = {
    reservationId: 'rsv_atomic',
    expiresAt: 60_000,
    mode: 'success',
  };
  const { result: admission } = await source.admitDirectCommand({
    command: { ...work, payload: JSON.stringify(payload) },
  });
  assert(admission._tag === 'Success');
  const command = { ...admission.success, outcome: null };
  const position = { serviceIndex: 1 };
  const readbackKey = 'service-materialization/command-read';
  await source.getServiceCommand(position);
  expect(await (await env.BUCKET.get(readbackKey))?.text()).toBe('1');
  await env.BUCKET.delete(readbackKey);

  await runInDurableObject(repo, ({ db }) => {
    db.run(
      sql`CREATE TRIGGER reject_pending_output BEFORE INSERT ON serviceVersionChainOutbox BEGIN SELECT RAISE(ABORT, 'pending-output-unavailable'); END`,
    );
  });
  const failed = await subscriber.receive([command]);
  expect(failed.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-original-execution-defect' },
  });
  const span = failed.telemetry.spans.find(
    entry => entry.name === 'ServiceVersionRepo.retainEvaluatedCommandTx',
  );
  expect(span?.status).toBe('error');
  expect(span?.attributes?.['error.cause']).toContain(
    'pending-output-unavailable',
  );
  expect(await readMaterialization()).toEqual(empty);
  expect(await env.BUCKET.head(readbackKey)).toBeNull();
  await runInDurableObject(repo, ({ db }) => {
    db.run(sql`DROP TRIGGER reject_pending_output`);
  });

  // 2 — Publication is still unavailable.
  const { result } = await subscriber.receive([command]);
  assert(result._tag === 'Success');
  const [evaluated] = result.success;
  assert.isDefined(evaluated);
  expect(evaluated).toMatchObject({
    ...command,
    outcome: { result: { _tag: 'Success' } },
    operations: [
      { operationName: 'create', operationIndex: 0 },
      { operationName: 'external', operationIndex: 1 },
      { operationName: 'update', operationIndex: 2 },
    ],
  });
  const evaluations = reservationWorkEvaluations;
  const pending = await readMaterialization();
  expect(pending).toMatchObject({
    resources: [{ id: 'rsv_atomic', expiresAt: 60_001 }],
    head: [
      { serviceIndex: 1, dispositionChainHash: evaluated.dispositionChainHash },
    ],
    changes: [{ resourceId: 'rsv_atomic', lastIndex: 1 }],
    outbox: [{ id: command.id, serviceIndex: 1 }],
  });
  expect((await subscriber.receive([command])).result).toEqual(result);
  const changed = { ...command, payload: '{}' };
  expect((await subscriber.receive([changed])).result).toMatchObject(mismatch);
  expect(await readMaterialization()).toEqual(pending);

  // Observe automatic publication before the branch read can trigger its own drain.
  await expect
    .poll(() => publication, { timeout: 5_000 })
    .toHaveBeenCalledWith({ commands: [evaluated] });
  // Projection enrollment can read the resources. A branch also needs published history.
  const ready = { success: { checkpoint: { caughtUpThrough: 1 } } };
  expect((await repo.readPage(null)).result).toMatchObject(ready);
  expect((await repo.readPage(null, 0)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'publication-unavailable' },
  });
  expect((await history.getEvaluatedCommand(position)).result).toEqual({
    _tag: 'Success',
    success: null,
  });

  // 3 — The outbox drains before the next retry.
  publication.mockRestore();
  await expect
    .poll(readMaterialization, { timeout: 5_000 })
    .toEqual({ ...pending, outbox: [] });
  expect((await subscriber.receive([command])).result).toEqual(result);
  expect((await repo.readPage(null, 0)).result).toMatchObject(ready);
  expect(reservationWorkEvaluations).toBe(evaluations);
  expect(await env.BUCKET.head(readbackKey)).toBeNull();
  const commands = [{ ...evaluated, payload: changed.payload }];
  const conflict = await history.appendEvaluatedCommands({ commands });
  expect(conflict.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-evaluated-command-mismatch' },
  });
  expect((await history.getEvaluatedCommand(position)).result).toEqual({
    _tag: 'Success',
    success: evaluated,
  });
});

// 1. Retain both outcomes. 2. Wait for replay. 3. Rebuild and verify identity.
it('retains noop and extension refusal without effects and restores both positions from history', async () => {
  // 1 — Neither command should change resources.
  const commands = [];
  for (const mode of ['noop', 'rejectExtension']) {
    const payload = { reservationId: `rsv_${mode}`, expiresAt: 60_000, mode };
    const command = { ...work, payload: JSON.stringify(payload) };
    const { result } = await source.admitDirectCommand({ command });
    assert(result._tag === 'Success');
    commands.push({ ...result.success, outcome: null });
  }
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  using subscriber = await repo.executeCommandSubscriber;
  const evaluated = [];
  for (const command of commands) {
    const { result } = await subscriber.receive([command]);
    assert(result._tag === 'Success');
    const [output] = result.success;
    assert.isDefined(output);
    evaluated.push(output);
    const { serviceIndex } = command;
    const retained = await source.getServiceCommand({ serviceIndex });
    expect(retained.result).toEqual({
      _tag: 'Success',
      success: { ...command, outcome: output.outcome },
    });
  }
  expect(evaluated.map(row => row.operations)).toEqual([[], []]);
  expect(evaluated[0]?.outcome.result._tag).toBe('Success');
  expect(evaluated[1]?.outcome.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'reservation-work-refused' },
  });
  await runDurableObjectAlarm(repo);
  await expect.poll(readMaterialization).toMatchObject({
    ...empty,
    head: [{ serviceIndex: 2 }],
  });
  const page = await history.getEvaluatedCommandPage({ afterIndex: 0 });
  expect(page.result).toEqual({
    _tag: 'Success',
    success: { rows: evaluated, lastIndex: 2 },
  });

  // 2 — A late push could restore the checkpoint before the pull checks identity.
  await source.onAlarm();
  await expect
    .poll(() => source.getRepoTableRows({ tableName: 'replaySubscribers' }))
    .toMatchObject({
      result: {
        success: { rows: [{ serviceVersion: 1, acknowledgedServiceIndex: 2 }] },
      },
    });
  // 3 — Rebuild from a single page after a mismatched pull.
  await runInDurableObject(repo, ({ db, schema }) => {
    db.delete(schema.materializationHead).run();
  });
  using replay = await repo.replayCommandsFanoutSubscriber({
    systemId: getInstanceSystemId(),
    serviceName: 'reservations',
  });
  const [first] = evaluated;
  assert.isDefined(first);
  const changed = { ...first, payload: '{}' };
  vi.spyOn(
    ServiceVersionChain.prototype,
    'getEvaluatedCommand',
  ).mockResolvedValueOnce({
    telemetry: page.telemetry,
    result: { _tag: 'Success', success: changed },
  });
  expect((await replay.catchup(2)).result).toMatchObject(mismatch);
  expect(await readMaterialization()).toEqual(empty);

  const restored = await replay.catchup(2);
  expect(restored.result._tag).toBe('Success');
  const pages = restored.telemetry.spans.filter(
    span => span.name === 'FanoutQueue.getPage',
  );
  expect(pages).toHaveLength(1);
  const pushed = await replay.receive({ rows: [changed], lastIndex: 2 });
  expect(pushed.result).toMatchObject(mismatch);
  expect(await readMaterialization()).toMatchObject({
    resources: [],
    changes: [],
    head: [{ serviceIndex: 2 }],
  });
});

const published = {
  ...work,
  payload: '{"reservationId":"rsv_one","expiresAt":0,"mode":"noop"}',
  id: 'cmd_one',
  serviceIndex: 1,
  outcome: {
    result: { _tag: 'Success', success: null },
    finalizedAt: new Date(0),
  },
  dispositionChainHash: 'a'.repeat(64),
  operations: [],
} as const;
const valid = {
  ...published,
  dispositionChainHash: advanceDispositionChainHash({
    previousDispositionChainHash: genesisDispositionChainHash(),
    serviceIndex: published.serviceIndex,
    commandId: published.id,
    outcome: published.outcome,
  }),
};
const third = { ...valid, id: 'cmd_three', serviceIndex: 3 } as const;
const gap = 'service-execution-history-gap';
const create = {
  modelName: 'reservation',
  modelVersion: 1,
  resourceId: 'rsv_one',
  operationName: 'create',
  operationIndex: 0,
  body: '{}',
} as const;
const early = {
  operationName: 'external',
  operationIndex: 0,
  externalContractName: 'recordReservationWork',
  externalContractVersion: 1,
  payload: { reservationId: 'rsv_one' },
} as const;
const later = { ...early, operationIndex: 1 };
const unbound = { ...early, externalContractName: 'other' };
const newer = { ...early, externalContractVersion: 2 };
const failure = {
  _tag: 'ZerospinError',
  code: 'refused',
  message: 'Refused',
  status: null,
  extra: null,
} as const;
const rejected = {
  ...published,
  operations: [early],
  outcome: { ...published.outcome, result: { _tag: 'Failure', failure } },
} as const;
const badBinding = 'external-operation-definition-unavailable';
const badModel = 'service-evaluated-command-model-invalid';
const badOperations = 'service-evaluated-command-operations-invalid';
const badOwner = 'service-evaluated-command-owner-mismatch';
const badOrder = 'service-evaluated-command-order-invalid';
const unknown = { ...create, modelName: 'other' };
const upgraded = { ...create, modelVersion: 2 };

it.each([
  ['owner', [{ ...published, serviceName: 'other' }], badOwner],
  ['duplicate position', [published, published], badOrder],
] as const)(
  'refuses invalid publication %s before provisioning ServiceVersionChain',
  async (_, commands, code) => {
    const { result } = await history.appendEvaluatedCommands({ commands });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    await runInDurableObject(history, (_, { storage }) => {
      expect(
        storage.sql.exec('SELECT name FROM sqlite_schema').toArray(),
      ).toEqual([]);
      expect(Array.from(storage.kv.list())).toEqual([]);
    });
    const page = await history.getEvaluatedCommandPage({ afterIndex: 0 });
    expect(page.result).toEqual({
      _tag: 'Success',
      success: { rows: [], lastIndex: 0 },
    });
  },
);

it.each([
  ['gap', [{ ...published, serviceIndex: 2 }], gap],
  ['gap in the suffix', [valid, third], gap],
  ['dispositionChainHash', [published], 'service-evaluated-command-invalid'],
  ['model', [{ ...published, operations: [unknown] }], badModel],
  ['model version', [{ ...published, operations: [upgraded] }], badModel],
  ['model body', [{ ...published, operations: [create] }], badOperations],
  ['failure with operations', [rejected], badOperations],
  ['duplicate', [{ ...published, operations: [early, early] }], badOperations],
  ['reversed', [{ ...published, operations: [later, early] }], badOperations],
  ['external name', [{ ...published, operations: [unbound] }], badBinding],
  ['external version', [{ ...published, operations: [newer] }], badBinding],
] as const)(
  'refuses invalid publication %s without advancing history',
  async (_, commands, code) => {
    const archiveAppend = vi.spyOn(
      ServiceVersionArchive.prototype,
      'appendEvaluatedCommands',
    );
    const { result } = await history.appendEvaluatedCommands({ commands });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(archiveAppend).not.toHaveBeenCalled();
    const page = await history.getEvaluatedCommandPage({ afterIndex: 0 });
    expect(page.result).toEqual({
      _tag: 'Success',
      success: { rows: [], lastIndex: 0 },
    });
  },
);

const models = { reservation, item: itemV1 };
const { definition } = makeResourceDbConfig({ models });
const metadata = { version: 1, createdAt: new Date(0), updatedAt: new Date(0) };
const id = (n: number): `itm_${string}` => `itm_${String(n).padStart(2, '0')}`;
const live = (n: number, lastIndex = 90, label = String(n)) => ({
  lastIndex,
  modelName: 'item',
  resourceId: id(n),
  deleted: false as const,
  resource: JSON.stringify({
    id: id(n),
    modelName: 'item',
    ...metadata,
    label,
    parentId: n === 0 ? id(64) : null,
  }),
});

it.each([
  ['branch-model-missing', { modelName: 'unknown' }],
  ['branch-resource-invalid', { resourceId: id(3) }],
] as const)('rolls back staged rows on %s', async (code, changed) => {
  await runInDurableObject(repo, ({ db, schema }) => {
    const position = schema.materializationHead.serviceIndex;
    const page = {
      rows: [live(1), { ...live(2), ...changed }],
      checkpoint: null,
    };
    expect(() =>
      importBranchPage(db, models, null, page, position),
    ).toThrowError(expect.objectContaining({ code }));
    expect(readBranchImport(db).cursor).toBeNull();
  });
  expect(await readMaterialization()).toEqual(empty);
});

// 1. Interrupt staging. 2. Install the final page. 3. Read back the tail.
it('resumes a split command page and installs its final resource identities and references', async () => {
  // 1 — The dependent row arrives before its parent.
  const first = {
    rows: Array.from({ length: 64 }, (_, i) => live(i)),
    checkpoint: null,
  };
  await runInDurableObject(repo, ({ db, schema }) => {
    const position = schema.materializationHead.serviceIndex;
    importBranchPage(db, models, null, first, position);
  });
  await evictDurableObject(repo);
  await runInDurableObject(repo, async ({ db, schema }, state) => {
    const { cursor } = readBranchImport(db);
    const position = schema.materializationHead.serviceIndex;
    const end = { lastIndex: 90, modelName: 'item', resourceId: id(63) };
    expect(cursor).toEqual(end);
    await Effect.runPromise(provisionDb({ db, definition }));
    // 2 — Reuse a deleted label and advance past the last changed row.
    const final = {
      rows: [
        live(64),
        live(65),
        {
          modelName: 'reservation',
          resourceId: 'rsv_one',
          lastIndex: 93,
          deleted: false as const,
          resource: JSON.stringify({
            modelName: 'reservation',
            id: 'rsv_one',
            expiresAt: 0,
            ...metadata,
          }),
        },
        { ...live(1, 101), deleted: true as const, resource: null },
        live(0, 103, '1'),
        { ...live(99, 104), deleted: true as const, resource: null },
      ],
      checkpoint: {
        caughtUpThrough: 105,
        dispositionChainHash: 'a'.repeat(64),
      },
    };
    importBranchPage(db, models, cursor, final, position);
    importBranchPage(db, models, cursor, final, position);
    const progress = readBranchImport(db);
    expect(progress.checkpoint).toEqual(final.checkpoint);
    const installed = db.select().from(models.item.drizzleSchema).all();
    expect(installed).toHaveLength(65);
    expect(installed.find(row => row.id === id(0))).toMatchObject({
      label: '1',
      parentId: id(64),
    });
    expect(installed.find(row => row.id === id(1))).toBeUndefined();
    expect(db.select().from(schema.serviceVersionChainOutbox).all()).toEqual(
      [],
    );
    // 3 — Read the same tail across live rows and tombstones.
    const release = { ...system.services.reservations.releases[1], models };
    expect(readPage(db, release, null, 105).checkpoint).toBeNull();
    const queries = vi.spyOn(state.storage.sql, 'exec');
    const tail = readPage(db, release, cursor, 105);
    expect(tail.rows).toMatchObject(
      final.rows.map(({ resource: _resource, ...identity }) => identity),
    );
    expect(tail.checkpoint).toEqual(final.checkpoint);
    expect(queries).toHaveBeenCalledTimes(3);
    queries.mockClear();
    const changed = { lastIndex: 103, modelName: 'item', resourceId: id(0) };
    const markers = readPage(db, release, changed, 105);
    expect(markers.rows).toEqual([final.rows.at(-1)]);
    expect(queries).toHaveBeenCalledTimes(1);
    queries.mockClear();
    expect(readPage(db, release, progress.cursor, 105)).toEqual({
      rows: [],
      checkpoint: final.checkpoint,
    });
    expect(queries).toHaveBeenCalledTimes(1);
    queries.mockRestore();
  });
});
