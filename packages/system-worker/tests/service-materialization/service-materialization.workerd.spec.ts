import { makeResourceDbConfig } from '@zerospin/core/drizzle/make/makeDbConfig/makeDbConfig';
import { provisionDb } from '@zerospin/core/drizzle/provisionDb/provisionDb';
import { defineModel } from '@zerospin/core/models/defineModel';
import { makeModelVersion } from '@zerospin/core/models/make/makeModelVersion';
import { modelRef } from '@zerospin/core/models/modelRef';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData } from '@zerospin/core/system/types';
import { makeZerospinError } from '@zerospin/error';
import type { IRpcEnvelope } from '@zerospin/logger';
import { readPage } from '@zerospin/owner-release-worker/ServiceVersionRepo/readPage';
import { ServiceVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { makeDrizzleSchemaFromTable, primitives } from '@zerospin/shapes';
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
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  importBranchPage,
  readBranchImport,
} from '../../src/resourceBranch/importBranchPage.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
import {
  reservationWorkEvaluations,
  resetReservationWorkEvaluations,
} from '../declarations/contracts/performReservationWorkV1.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      MATERIALIZATION_TEST_REPO: DurableObjectNamespace<ServiceVersionRepo>;
    }
  }
}

beforeEach(() => {
  resetReservationWorkEvaluations();
});

const resources = makeDrizzleSchemaFromTable(reservation.table);

beforeEach(async () => {
  await reset();
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
});
afterEach(() => vi.restoreAllMocks());

const serviceChain = () =>
  env.SERVICE_CHAIN.getByName(`sc_${getInstanceSystemId()}/reservations`);

async function admitWork(
  reservationId: string,
  mode: 'success' | 'noop' | 'failure' | 'rejectExtension',
) {
  const { result } = await serviceChain().admitDirectSystemCommand({
    command: {
      commandName: 'performReservationWork',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId, expiresAt: 60_000, mode }),
      serviceName: 'reservations',
      serviceVersion: 1,
      kind: 'system',
    },
  });
  if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
  return { ...result.success, outcome: null };
}

it('commits resources, checkpoint and complete output together, then recovers the original command locally or from history', async () => {
  const repo = env.MATERIALIZATION_TEST_REPO.getByName(
    `svr_${getInstanceSystemId()}/reservations/1`,
  );
  const history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${getInstanceSystemId()}/reservations/1`,
  );
  const publication = vi
    .spyOn(ServiceVersionChain.prototype, 'appendEvaluatedCommands')
    .mockResolvedValue(
      await Effect.runPromise(
        makeWorkerRpcEnvelope(
          Effect.fail(makeZerospinError('publication-unavailable')),
        ),
      ),
    );
  using subscriber = await repo.executeCommandSubscriber;
  // Admit through the root Chain while this test controls each owner delivery.
  vi.spyOn(
    ServiceVersionRepo.prototype,
    'executeCommandSubscriber',
    'get',
  ).mockImplementation(() => {
    throw new Error('Original delivery paused');
  });
  const command = await admitWork('rsv_atomic', 'success');
  const readbackKey = 'service-materialization/command-read';
  await serviceChain().getServiceCommand({
    serviceIndex: command.serviceIndex,
  });
  const observedRead = await env.BUCKET.get(readbackKey);
  expect(await observedRead?.text()).toBe(String(command.serviceIndex));
  await env.BUCKET.delete(readbackKey);

  await runInDurableObject(repo, ({ db }) => {
    db.run(
      sql`CREATE TRIGGER reject_pending_output BEFORE INSERT ON serviceVersionChainOutbox BEGIN SELECT RAISE(ABORT, 'pending-output-unavailable'); END`,
    );
  });
  expect(await subscriber.receive([command])).toMatchObject({
    result: {
      _tag: 'Failure',
      failure: { code: 'service-original-execution-defect' },
    },
    telemetry: {
      spans: expect.arrayContaining([
        expect.objectContaining({
          name: 'ServiceVersionRepo.retainEvaluatedCommandTx',
          status: 'error',
          attributes: expect.objectContaining({
            'error.cause': expect.stringContaining(
              'pending-output-unavailable',
            ),
          }),
        }),
      ]),
    },
  });
  expect(
    await runInDurableObject(repo, ({ db, schema }) => ({
      resources: db.select().from(resources).all(),
      head: db.select().from(schema.materializationHead).all(),
      outbox: db.select().from(schema.serviceVersionChainOutbox).all(),
    })),
  ).toEqual({ resources: [], head: [], outbox: [] });
  expect(await env.BUCKET.head(readbackKey)).toBeNull();
  await runInDurableObject(repo, ({ db }) => {
    db.run(sql`DROP TRIGGER reject_pending_output`);
  });

  const result = (await subscriber.receive([command])).result;
  if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
  const evaluated = result.success[0];
  if (evaluated === undefined) {
    expect.fail('Expected complete evaluated command');
  }
  expect(evaluated).toMatchObject({
    ...command,
    outcome: { result: { _tag: 'Success' } },
  });
  expect(
    evaluated.operations.map(({ operationName, operationIndex }) => [
      operationName,
      operationIndex,
    ]),
  ).toEqual([
    ['create', 0],
    ['external', 1],
    ['update', 2],
  ]);
  const evaluations = reservationWorkEvaluations;
  expect((await subscriber.receive([command])).result).toEqual(result);
  expect(
    (await subscriber.receive([{ ...command, payload: '{"mismatch":true}' }]))
      .result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-command-identity-mismatch' },
  });
  expect(reservationWorkEvaluations).toBe(evaluations);

  const pending = await runInDurableObject(repo, ({ db, schema }) => ({
    resources: db.select().from(resources).all(),
    head: db.select().from(schema.materializationHead).all(),
    outbox: db.select().from(schema.serviceVersionChainOutbox).all(),
  }));
  expect(pending.resources).toMatchObject([
    { id: 'rsv_atomic', expiresAt: 60_001 },
  ]);
  expect(pending.head).toMatchObject([{ serviceIndex: 1 }]);
  expect(pending.outbox).toHaveLength(1);
  // Observe automatic publication before the branch read can trigger its own drain.
  await expect
    .poll(() => publication, { timeout: 5_000 })
    .toHaveBeenCalledWith({ commands: [evaluated] });
  // Projection enrollment can read the resources. A branch also needs published history.
  expect((await repo.readPage(null)).result).toMatchObject({
    success: { checkpoint: { caughtUpThrough: 1 } },
  });
  expect((await repo.readPage(null, 0)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'publication-unavailable' },
  });
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.commands).all(),
    ),
  ).toEqual([]);

  publication.mockRestore();
  await expect
    .poll(
      () =>
        runInDurableObject(repo, ({ db, schema }) =>
          db.select().from(schema.serviceVersionChainOutbox).all(),
        ),
      { timeout: 5_000 },
    )
    .toEqual([]);
  expect((await subscriber.receive([command])).result).toEqual(result);
  expect((await repo.readPage(null, 0)).result).toMatchObject({
    success: { checkpoint: { caughtUpThrough: 1 } },
  });
  expect(reservationWorkEvaluations).toBe(evaluations);
  expect(await env.BUCKET.head(readbackKey)).toBeNull();
  expect(
    (
      await history.appendEvaluatedCommands({
        commands: [{ ...evaluated, payload: '{"mismatch":true}' }],
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-evaluated-command-mismatch' },
  });
  expect(
    (
      await history.getEvaluatedCommand({
        serviceIndex: evaluated.serviceIndex,
      })
    ).result,
  ).toEqual({ _tag: 'Success', success: evaluated });
});

/*
 * 1. Execute both commands and check their outcomes and resources.
 * 2. Wait for publication and acknowledgement of the final push.
 * 3. Rebuild from history and check command identity on pull and push.
 */
it('retains noop and failure outcomes without model changes', async () => {
  const source = serviceChain();
  const repo = env.MATERIALIZATION_TEST_REPO.getByName(
    `svr_${getInstanceSystemId()}/reservations/1`,
  );
  const history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${getInstanceSystemId()}/reservations/1`,
  );

  // 1 — Neither outcome should write a reservation.
  const noop = await admitWork('rsv_noop', 'noop');
  const failure = await admitWork('rsv_failure', 'rejectExtension');
  expect(
    (await source.executeCommandsThrough(failure.serviceIndex)).result,
  ).toEqual({ _tag: 'Success', success: undefined });

  using subscriber = await repo.executeCommandSubscriber;
  const evaluated = [];
  for (const command of [noop, failure]) {
    const { result } = await subscriber.receive([command]);
    if (result._tag !== 'Success' || result.success[0] === undefined) {
      expect.fail(JSON.stringify(result));
    }
    const output = result.success[0];
    evaluated.push(output);
    expect(
      (await source.getServiceCommand({ serviceIndex: command.serviceIndex }))
        .result,
    ).toEqual({
      _tag: 'Success',
      success: { ...command, outcome: output.outcome },
    });
  }
  expect(
    evaluated.map(command => [command.outcome.result._tag, command.operations]),
  ).toEqual([
    ['Success', []],
    ['Failure', []],
  ]);
  expect(
    await runInDurableObject(repo, ({ db }) =>
      db.select().from(resources).all(),
    ),
  ).toEqual([]);

  // 2 — Publication alone does not prove that live replay has finished.
  await runDurableObjectAlarm(repo);
  await expect
    .poll(() =>
      runInDurableObject(repo, ({ db, schema }) =>
        db.select().from(schema.serviceVersionChainOutbox).all(),
      ),
    )
    .toEqual([]);
  expect(
    (await history.getEvaluatedCommandPage({ afterIndex: 0 })).result,
  ).toEqual({
    _tag: 'Success',
    success: { rows: evaluated, lastIndex: 2 },
  });

  // A late push could restore the checkpoint before the pull checks identity.
  await source.onAlarm();
  await expect
    .poll(async () => {
      const { result }: IRpcEnvelope<IRepoTableData> =
        await source.getRepoTableRows({ tableName: 'replaySubscribers' });
      return result;
    })
    .toMatchObject({
      _tag: 'Success',
      success: {
        rows: [
          { serviceVersion: 1, acknowledgedServiceIndex: failure.serviceIndex },
        ],
      },
    });

  // 3 — Rebuild this release's checkpoint from both published results in one page.
  await runInDurableObject(repo, ({ db, schema }) => {
    db.delete(schema.materializationHead).run();
  });
  using replay = await repo.replayCommandsFanoutSubscriber({
    systemId: getInstanceSystemId(),
    serviceName: 'reservations',
  });
  const first = await history.getEvaluatedCommand({ serviceIndex: 1 });
  if (first.result._tag !== 'Success' || first.result.success === null) {
    expect.fail('Expected the first finalized command');
  }
  vi.spyOn(
    ServiceVersionChain.prototype,
    'getEvaluatedCommand',
  ).mockResolvedValueOnce({
    ...first,
    result: {
      _tag: 'Success',
      success: { ...first.result.success, payload: '{"changed":true}' },
    },
  });
  expect((await replay.catchup(2)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-command-identity-mismatch' },
  });

  const restored = await replay.catchup(2);
  expect(restored.result._tag).toBe('Success');
  expect(
    restored.telemetry.spans.filter(
      span => span.name === 'FanoutQueue.getPage',
    ),
  ).toHaveLength(1);
  expect(
    (
      await replay.receive({
        rows: [{ ...first.result.success, payload: '{"changed":true}' }],
        lastIndex: 2,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-command-identity-mismatch' },
  });
});

it('resumes a split command page and installs its final resource identities and references', async () => {
  const repo = env.MATERIALIZATION_TEST_REPO.getByName(
    `svr_${getInstanceSystemId()}/reservations/1`,
  );
  const item = defineModel({ name: 'item', abbreviation: 'itm' });
  const models = {
    reservation,
    item: makeModelVersion(item, {
      version: 1,
      attributes: {
        label: primitives.text({ unique: true }),
        parentId: modelRef({
          model: item,
          relation: 'parent',
          inverse: 'children',
          nullable: true,
        }),
      },
      indexes: [],
    }),
  };
  const {
    definition,
    schema: { item: items },
  } = makeResourceDbConfig({ models });
  const id = (n: number): `itm_${string}` =>
    `itm_${String(n).padStart(2, '0')}`;
  const live = (n: number, lastIndex = 90, label = String(n)) => ({
    lastIndex,
    modelName: 'item',
    resourceId: id(n),
    deleted: false as const,
    resource: JSON.stringify({
      id: id(n),
      modelName: 'item',
      version: 1,
      createdAt: new Date(0),
      updatedAt: new Date(0),
      label,
      parentId: n === 0 ? id(64) : null,
    }),
  });
  const first = {
    rows: Array.from({ length: 64 }, (_, i) => live(i)),
    checkpoint: null,
  };
  await runInDurableObject(repo, ({ db, schema }) =>
    importBranchPage(
      db,
      models,
      null,
      first,
      schema.materializationHead.serviceIndex,
    ),
  );
  await evictDurableObject(repo);
  await runInDurableObject(repo, async ({ db, schema }, state) => {
    const { cursor } = readBranchImport(db);
    expect(cursor).toEqual({
      lastIndex: 90,
      modelName: 'item',
      resourceId: id(63),
    });
    await Effect.runPromise(provisionDb({ db, definition }));
    // The missing parent is on the second page. A copied child's new label
    // reuses a unique value released by a deletion, and command 105 touched no rows.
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
            version: 1,
            id: 'rsv_one',
            expiresAt: 0,
            createdAt: new Date(0),
            updatedAt: new Date(0),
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
    importBranchPage(
      db,
      models,
      cursor,
      final,
      schema.materializationHead.serviceIndex,
    );
    importBranchPage(
      db,
      models,
      cursor,
      final,
      schema.materializationHead.serviceIndex,
    );
    expect(readBranchImport(db).checkpoint).toEqual(final.checkpoint);
    const installed = db.select().from(items).all();
    expect(installed).toHaveLength(65);
    expect(installed.find(row => row.id === id(0))).toMatchObject({
      label: '1',
      parentId: id(64),
    });
    expect(installed.find(row => row.id === id(1))).toBeUndefined();
    expect(db.select().from(schema.serviceVersionChainOutbox).all()).toEqual(
      [],
    );
    const release = { ...system.services.reservations.releases[1], models };
    expect(readPage(db, release, null, 105).checkpoint).toBeNull();
    const queries = vi.spyOn(state.storage.sql, 'exec');
    const tail = readPage(
      db,
      release,
      { lastIndex: 90, modelName: 'item', resourceId: id(63) },
      105,
    );
    expect(tail.rows.map(row => [row.resourceId, row.deleted])).toEqual([
      [id(64), false],
      [id(65), false],
      ['rsv_one', false],
      [id(1), true],
      [id(0), false],
      [id(99), true],
    ]);
    expect(tail.checkpoint).toEqual(final.checkpoint);
    expect(queries).toHaveBeenCalledTimes(3);
    queries.mockClear();
    const markers = readPage(
      db,
      release,
      { lastIndex: 103, modelName: 'item', resourceId: id(0) },
      105,
    );
    expect(markers.rows).toMatchObject([
      { resourceId: id(99), deleted: true, resource: null },
    ]);
    expect(queries).toHaveBeenCalledTimes(1);
    queries.mockClear();
    expect(
      readPage(
        db,
        release,
        { lastIndex: 104, modelName: 'item', resourceId: id(99) },
        105,
      ),
    ).toEqual({ rows: [], checkpoint: final.checkpoint });
    expect(queries).toHaveBeenCalledTimes(1);
    queries.mockRestore();
  });
});
