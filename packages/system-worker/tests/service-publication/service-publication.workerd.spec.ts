import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IRepoTableData } from '@zerospin/core/system/types';
import { emptyTelemetryBatch, type IRpcEnvelope } from '@zerospin/logger';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import { afterEach, expect, it, vi } from 'vitest';

import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { ServiceVersionArchive } from '../../src/ServiceVersionArchive/ServiceVersionArchive.ts';
import { ServiceVersionChain } from '../../src/ServiceVersionChain/ServiceVersionChain.ts';
import { serviceVersionChainNameUtils } from '../../src/ServiceVersionChain/serviceVersionChainName.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import {
  configureServingSystemSpec,
  listPinnedOwnerReleases,
  readServingSystemSpec,
} from '../../src/workerConfiguration/workerConfiguration.ts';
import { reservationV1 as reservation } from '../declarations/models/reservationV1.ts';

import {
  reservationEvaluations,
  resetReservationEvaluations,
} from './createReservationV1.ts';
import config, { pinnedOlderConfig, system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      CUTOVER_SERVICE_VERSION_CHAIN: Env['SERVICE_VERSION_CHAIN'];
    }
  }
}

afterEach(async () => {
  vi.restoreAllMocks();
  resetReservationEvaluations();
  await reset();
});

it('retries a lost publication reply after ServiceVersionRepo eviction without evaluating again', async () => {
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');

  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const repo = env.SERVICE_VERSION_REPO.getByName(
    `svr_${getInstanceSystemId()}/reservations/1`,
  );
  const history = env.SERVICE_VERSION_CHAIN.getByName(
    `svc_${getInstanceSystemId()}/reservations/1`,
  );
  const resources = makeDrizzleSchemaFromTable(reservation.table);
  let lostReplies = 0;

  const append = ServiceVersionChain.prototype.appendEvaluatedCommands;
  const publication = vi
    .spyOn(ServiceVersionChain.prototype, 'appendEvaluatedCommands')
    .mockImplementation(async function (this: ServiceVersionChain, props) {
      const reply = await append.call(this, props);
      if (reply.result._tag === 'Success') {
        lostReplies += 1;
        throw new Error('Lost publication reply after durable commit');
      }
      return reply;
    });

  let archiveFault: 'before commit' | 'after commit' | null = 'before commit';
  let lostArchiveReplies = 0;
  const appendArchive = ServiceVersionArchive.prototype.appendEvaluatedCommands;
  vi.spyOn(
    ServiceVersionArchive.prototype,
    'appendEvaluatedCommands',
  ).mockImplementation(async function (this: ServiceVersionArchive, props) {
    if (this.key.serviceVersion !== 1) return appendArchive.call(this, props);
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

  const evaluationsBefore = reservationEvaluations;
  const command = {
    commandName: 'createReservation',
    contractVersion: 1,
    payload: JSON.stringify({ reservationId: 'rsv_one', expiresAt: 60_000 }),
    serviceName: 'reservations',
    serviceVersion: 1,
    kind: 'system',
  } as const;
  const delivery = {
    source: { systemId: getInstanceSystemId(), serviceName: 'reservations' },
    position: { sourceIndex: 1, operationIndex: 4 },
    command,
  };
  const admission = (await source.admitFromServiceChain(delivery)).result;
  if (admission._tag === 'Failure') expect.fail(admission.failure.message);
  const id = admission.success.id;
  expect((await source.executeCommandsThrough(1)).result).toMatchObject({
    _tag: 'Success',
  });
  await expect.poll(() => lostReplies).toBeGreaterThan(0);

  const pending = await runInDurableObject(repo, ({ db, schema }) => ({
    resources: db.select().from(resources).all(),
    head: db.select().from(schema.materializationHead).all(),
    outbox: db.select().from(schema.serviceVersionChainOutbox).all(),
  }));
  expect(pending.resources).toMatchObject([
    { id: 'rsv_one', expiresAt: 60_000 },
  ]);
  expect(pending.head).toMatchObject([{ serviceIndex: 1 }]);
  expect(pending.outbox).toMatchObject([
    { id, serviceIndex: 1, serviceVersion: 1 },
  ]);
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.commands).all(),
    ),
  ).toEqual(pending.outbox);
  // The counter belongs to the original release program.
  await expect.poll(() => reservationEvaluations).toBe(evaluationsBefore + 1);
  const evaluations = reservationEvaluations;
  const retainedCommand = (
    await history.getEvaluatedCommand({ serviceIndex: 1 })
  ).result;

  const compactedThrough = async () => {
    const { result }: IRpcEnvelope<IRepoTableData> =
      await source.getRepoTableRows({
        tableName: 'finalizedPosition',
      });
    if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
    return result.success.rows[0]?.compactedThroughIndex;
  };
  expect(await compactedThrough()).toBe(0);

  publication.mockRestore();
  await evictDurableObject(repo);
  await runDurableObjectAlarm(repo);
  await expect
    .poll(() =>
      runInDurableObject(repo, ({ db, schema }) => ({
        resources: db.select().from(resources).all(),
        head: db.select().from(schema.materializationHead).all(),
        outbox: db.select().from(schema.serviceVersionChainOutbox).all(),
      })),
    )
    .toEqual({ ...pending, outbox: [] });
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.commands).all(),
    ),
  ).toEqual(pending.outbox);
  expect(reservationEvaluations).toBe(evaluations);
  await expect
    .poll(async () => {
      await source.onAlarm();
      return compactedThrough();
    })
    .toBe(1);
  const rows = async (tableName: string) => {
    const { result }: IRpcEnvelope<IRepoTableData> =
      await source.getRepoTableRows({ tableName });
    if (result._tag === 'Failure') expect.fail(JSON.stringify(result.failure));
    return result.success.rows;
  };
  const progress = await rows('admissionPosition');
  const mapping = await rows('recordedCommandAdmissions');
  expect(mapping).toEqual([
    {
      source: JSON.stringify([getInstanceSystemId(), 'reservations']),
      sourceIndex: 1,
      operationIndex: 4,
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
  expect((await source.admitFromServiceChain(delivery)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-finalized-history-missing' },
  });
  expect(await rows('admissionPosition')).toEqual(progress);
  expect(await rows('recordedCommandAdmissions')).toEqual(mapping);
  expect((await source.admitFromServiceChain(delivery)).result).toEqual(
    admission,
  );
  expect(
    (
      await source.admitFromServiceChain({
        ...delivery,
        command: { ...command, payload: command.payload + ' ' },
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'service-recorded-command-conflict' },
  });
  expect(await rows('admissionPosition')).toEqual(progress);
  expect(await rows('recordedCommandAdmissions')).toEqual(mapping);

  expect(
    (await source.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: { id, serviceIndex: 1 },
  });

  archiveFault = 'after commit';
  expect(
    Exit.isFailure(
      await runInDurableObject(history, instance =>
        config.managedRuntime.runPromise(
          instance.archiveFanout.drain().pipe(Effect.exit),
        ),
      ),
    ),
  ).toBe(true);
  expect(lostArchiveReplies).toBeGreaterThan(0);
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.archiveFanoutSubscribers).all(),
    ),
  ).toMatchObject([{ acknowledgedServiceIndex: 0 }]);
  archiveFault = null;
  await evictDurableObject(history);
  await runInDurableObject(history, instance =>
    config.managedRuntime.runPromise(instance.archiveFanout.drain()),
  );
  expect(
    await runInDurableObject(history, ({ db, schema }) =>
      db.select().from(schema.commands).all(),
    ),
  ).toEqual([]);
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
  ).toEqual(retainedCommand);
  expect(reservationEvaluations).toBe(evaluations);
}, 20_000);

it('restores the branch predecessor through enrollment and evaluates the next command on the child release', async () => {
  const systemId = getInstanceSystemId();
  const serviceName = 'reservations';
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const catalog = env.SYSTEM_REPO.getByName('system');
  const current = readServingSystemSpec();
  if (current === undefined) expect.fail('Expected the stable System Worker');
  const select = (spec: typeof current) => {
    env.ZEROSPIN_SYSTEM_SPEC_HASH = spec.hash;
    configureServingSystemSpec(
      JSON.stringify({ spec, ownerReleases: listPinnedOwnerReleases() }),
    );
  };
  const admit = (index: number) =>
    source.admitDirectSystemCommand({
      command: {
        serviceName,
        serviceVersion: 1,
        contractVersion: 1,
        kind: 'system',
        commandName: 'createReservation',
        payload: JSON.stringify({
          reservationId: 'rsv_branch_' + index,
          expiresAt: 60_000,
        }),
      },
    });
  try {
    const first = makeSystemSpec({ system: pinnedOlderConfig().system });
    // The fixture owner Workers were built with the full declaration.
    expect(
      (await catalog.registerSystemSpec({ spec: current })).result._tag,
    ).toBe('Success');
    select(first);
    expect(
      (await catalog.registerSystemSpec({ spec: first })).result._tag,
    ).toBe('Success');
    expect((await catalog.initialize()).result._tag).toBe('Success');
    expect((await admit(1)).result._tag).toBe('Success');
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    await expect
      .poll(async () => {
        await source.onAlarm();
        const { result }: IRpcEnvelope<IRepoTableData> =
          await source.getRepoTableRows({ tableName: 'finalizedPosition' });
        return result;
      })
      .toMatchObject({
        _tag: 'Success',
        success: { rows: [{ compactedThroughIndex: 1 }] },
      });
    select(current);
    expect(
      (await catalog.registerSystemSpec({ spec: current })).result._tag,
    ).toBe('Success');
    expect((await source.enrollServiceReleases()).result._tag).toBe('Success');
    const enrollment: IRpcEnvelope<IRepoTableData> =
      await source.getRepoTableRows({ tableName: 'replaySubscribers' });
    expect(enrollment.result).toMatchObject({
      success: {
        rows: expect.arrayContaining([
          expect.objectContaining({
            serviceVersion: 2,
            listed: true,
            pendingBranchFloor: 1,
          }),
        ]),
      },
    });
    // The self-hosted fixture binds its executable inventory at construction.
    await evictDurableObject(source);
    expect((await source.awaitStartup()).result._tag).toBe('Success');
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
    const openChild = () =>
      Effect.runPromise(
        getServiceVersionRepo({
          key: { systemId, serviceName, serviceVersion: 2 },
        }),
      );
    await expect
      .poll(
        async () => {
          const child = await openChild();
          try {
            return (await child.awaitStartup()).result._tag;
          } catch (error) {
            return String(error);
          }
        },
        { timeout: 5000 },
      )
      .toBe('Success');
    const child = await openChild();
    expect(lostAcknowledgement).toBe(true);
    expect((await child.readPage(null, 1)).result).toMatchObject({
      _tag: 'Success',
      success: {
        rows: [
          {
            modelName: 'reservation',
            resourceId: 'rsv_branch_1',
            deleted: false,
          },
        ],
        checkpoint: { caughtUpThrough: 1 },
      },
    });
    expect(
      (await child.awaitEvaluatedCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { outcome: { result: { _tag: 'Success', success: null } } },
    });
    const original = await Effect.runPromise(
      getServiceVersionRepo({
        key: { systemId, serviceName, serviceVersion: 1 },
      }),
    );
    expect((await original.readPage(null, 1)).result).toMatchObject({
      _tag: 'Success',
      success: { rows: [{ resourceId: 'rsv_branch_1' }] },
    });
    expect((await admit(2)).result._tag).toBe('Success');
    expect(
      (await child.awaitEvaluatedCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        outcome: { result: { _tag: 'Success', success: 'evaluated-by-v2' } },
      },
    });
    const history = env.CUTOVER_SERVICE_VERSION_CHAIN.getByName(
      Effect.runSync(
        serviceVersionChainNameUtils.makeName({
          systemId,
          serviceName,
          serviceVersion: 2,
        }),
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
    // Position 1 was compacted before enrollment. Replay preparation must read it from published history.
    expect(
      (
        await source.prepareServiceReplayInput({
          systemId,
          serviceName,
          serviceIndex: 1,
          commandId: inherited.id,
          receivingServiceVersion: 2,
        })
      ).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        _tag: 'Prepared',
        sourcePayload: { reservationId: 'rsv_branch_1' },
      },
    });
    expect(result.success.rows.map(row => row.serviceIndex)).toEqual([1]);
    expect(result.success.lastIndex).toBe(2);
    expect(
      (
        await source.readPredecessorHistoryPage({
          serviceVersion: 2,
          afterIndex: 1,
          maxIndex: 2,
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-branch-history-page-out-of-range' },
    });
    const subscriberProgress = async () => {
      const { result }: IRpcEnvelope<IRepoTableData> =
        await source.getRepoTableRows({
          tableName: 'replaySubscribers',
        });
      if (result._tag !== 'Success') expect.fail(JSON.stringify(result));
      return result.success.rows.find(row => row.serviceVersion === 2)
        ?.acknowledgedServiceIndex;
    };
    await expect.poll(subscriberProgress).toBe(2);
    expect(
      (
        await source.acknowledgeServiceBranch({
          serviceVersion: 2,
          caughtUpThrough: 1,
        })
      ).result._tag,
    ).toBe('Success');
    expect(await subscriberProgress()).toBe(2);
    // Retry the adopted checkpoint after V2 has published a later command.
    expect(
      (
        await history.initializeBranchHistory({
          caughtUpThrough: 1,
          dispositionChainHash: inherited.dispositionChainHash,
        })
      ).result._tag,
    ).toBe('Success');
    expect((await history.getInputCheckpoint()).result).toMatchObject({
      _tag: 'Success',
      success: { serviceIndex: 2 },
    });
    expect(
      (
        await source.executeDirectSystemCommand({
          command: {
            kind: 'system',
            serviceName,
            serviceVersion: 2,
            contractVersion: 2,
            commandName: 'createReservation',
            payload: JSON.stringify({
              reservationId: 'rsv_branch_3',
              expiresAt: 60_000,
            }),
          },
        })
      ).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { result: { _tag: 'Success', success: 'evaluated-by-v2' } },
    });
  } finally {
    select(current);
  }
}, 20_000);
