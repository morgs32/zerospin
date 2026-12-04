import { makeNodeCommandId } from '@zerospin/core/contracts/commandIds';
import { EncodedServiceCommandSchema } from '@zerospin/core/contracts/CommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { newWebSocketRpcSession } from 'capnweb';
import {
  createExecutionContext,
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
  waitOnExecutionContext,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { getTableName, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
  getServiceVersionArchive,
  getServiceVersionChain,
} from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import type { IServiceVersionRepo } from '../../src/ServiceVersionRepo/types.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';

import type {
  ExternalDeliveryControls,
  ExternalDeliveryRepo,
} from './externalDeliveryTestWorkers.ts';
import { pinnedOlderConfig, system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      EXTERNAL_DELIVERY_V1_CONTROL: Service<ExternalDeliveryControls>;
      EXTERNAL_DELIVERY_V2_CONTROL: Service<ExternalDeliveryControls>;
      EXTERNAL_DELIVERY_V1_REPO: DurableObjectNamespace<ExternalDeliveryRepo>;
      PINNED_NEWER_SERVICE_REPO: IDORepoNamespaces['SERVICE_VERSION_REPO'];
      PINNED_OLDER_SERVICE_REPO: IDORepoNamespaces['SERVICE_VERSION_REPO'];
      PINNED_OLDER_SERVICE_VERSION_CHAIN: IDORepoNamespaces['SERVICE_VERSION_CHAIN'];
      PINNED_NEWER_SERVICE_VERSION_CHAIN: IDORepoNamespaces['SERVICE_VERSION_CHAIN'];
    }
  }
}

const fixture = {
  systemId: getInstanceSystemId(),
  serviceName: 'reservations',
  serviceVersion: 1,
} as const;

const it = test.skipIf(env.EXTERNAL_DELIVERY_V1_CONTROL === undefined);

const olderControls = () => env.EXTERNAL_DELIVERY_V1_CONTROL;
const newerControls = () => env.EXTERNAL_DELIVERY_V2_CONTROL;
const resetControls = () =>
  Promise.all([
    olderControls()?.resetExternalDelivery(),
    newerControls()?.resetExternalDelivery(),
  ]);

const readProbeAttempts = async () =>
  [
    await olderControls().getProbeAttempts(),
    await newerControls().getProbeAttempts(),
  ].flat();

const getRepo = () =>
  Effect.runPromise(getServiceVersionRepo({ key: fixture }));
const getHistory = () =>
  Effect.runPromise(getServiceVersionChain({ key: fixture }));
const getRepoControl = () =>
  env.EXTERNAL_DELIVERY_V1_REPO.getByName(
    `svr_${getInstanceSystemId()}/reservations/1`,
  );
const getReservationWorkRequests = () =>
  olderControls().getReservationWorkRequests();
const getReservationWorkEvaluations = () =>
  olderControls().getReservationWorkEvaluations();

async function getRepoRows(
  repo: Pick<IServiceVersionRepo, 'getRepoTableRows'>,
  tableName: string,
) {
  const { result } = await repo.getRepoTableRows({ tableName });
  if (result._tag === 'Failure') throw new Error(result.failure.code);
  return result.success.rows;
}

const getResources = (repo: Awaited<ReturnType<typeof getRepo>>) =>
  getRepoRows(repo, getTableName(reservationV1.drizzleSchema));
const getHead = (repo: Awaited<ReturnType<typeof getRepo>>) =>
  getRepoRows(repo, 'materializationHead');
const getMaterialization = async (
  repo: Awaited<ReturnType<typeof getRepo>>,
) => ({ resources: await getResources(repo), head: await getHead(repo) });

beforeEach(async () => {
  await reset();
  await resetControls();
  const systemRepo = env.SYSTEM_REPO.getByName('system');
  if (env.PINNED_OLDER_SERVICE_REPO !== undefined) {
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system: pinnedOlderConfig().system }),
        })
      ).result._tag,
    ).toBe('Success');
  }
  expect(
    (await systemRepo.registerSystemSpec({ spec: makeSystemSpec({ system }) }))
      .result._tag,
  ).toBe('Success');
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  expect((await source.executeCommandsThrough(0)).result._tag).toBe('Success');
  await runDurableObjectAlarm(source);
  await runInDurableObject(source, (_, { storage }) => storage.deleteAlarm());
});

afterEach(async () => {
  await resetControls();
  vi.restoreAllMocks();
  await reset();
});

describe('Service version repo invocation', () => {
  const window = { timeout: 5_000 };

  function probe(
    enqueueIndex: number,
    reservationId: string,
    mode: 'success' | 'failure' | 'held',
  ) {
    return {
      enqueueIndex,
      externalCommandId: `cmd_invocation_${enqueueIndex}` as const,
      externalContractName: 'probeReservationWork',
      externalContractVersion: 1,
      parentServiceIndex: 1,
      payload: { reservationId, mode, finalizer: false },
    };
  }

  const source = () =>
    env.SERVICE_CHAIN.getByName(`sc_${getInstanceSystemId()}/reservations`);

  // The Chain handoff is implemented separately. Give its admission callback the assignments it owns.
  async function retainAssignments(...assignments: ReturnType<typeof probe>[]) {
    await runInDurableObject(source(), ({ db, schema }) => {
      db.insert(schema.externalOperationOutbox)
        .values(
          assignments.map(assigned => ({
            externalCommandId: assigned.externalCommandId,
            externalContractName: assigned.externalContractName,
            externalContractVersion: assigned.externalContractVersion,
            parentServiceIndex: assigned.parentServiceIndex,
            serviceVersion: 1,
            payload: JSON.stringify(assigned.payload),
            timeoutMs: 30_000,
            foreground: true,
            attemptDeadline: Date.now() + 120_000,
          })),
        )
        .run();
    });
  }

  beforeEach(async () => {
    expect(
      (
        await source().executeDirectSystemCommand({
          command: {
            kind: 'system',
            serviceName: 'reservations',
            serviceVersion: 1,
            commandName: 'createReservation',
            contractVersion: 1,
            payload: JSON.stringify({
              reservationId: 'rsv_parent',
              expiresAt: 1,
            }),
          },
        })
      ).result._tag,
    ).toBe('Success');
  });

  it('keeps one live provider call for 45 seconds and admits the next completion first', async () => {
    const repo = await getRepo();
    const control = getRepoControl();
    const slow = probe(1, 'rsv_42', 'held');
    const fast = probe(2, 'rsv_43', 'success');
    await retainAssignments(slow, fast);
    expect((await repo.enqueueInvocation(fast)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'external-invocation-enqueue-gap' },
    });
    expect((await repo.enqueueInvocation(slow)).result).toEqual({
      _tag: 'Success',
      success: { acknowledgedEnqueueIndex: 1 },
    });
    await expect
      .poll(() => olderControls().getProbeAttempts(), window)
      .toMatchObject([{ payload: slow.payload, finished: false }]);
    try {
      expect((await repo.enqueueInvocation(fast)).result).toEqual({
        _tag: 'Success',
        success: { acknowledgedEnqueueIndex: 2 },
      });
      await expect
        .poll(
          async () =>
            (await source().getServiceCommand({ serviceIndex: 2 })).result,
          window,
        )
        .toMatchObject({ success: { id: fast.externalCommandId } });
      await scheduler.wait(45_000);
      await control.runInvocationAlarm();
      expect((await repo.enqueueInvocation(slow)).result).toEqual({
        _tag: 'Success',
        success: { acknowledgedEnqueueIndex: 2 },
      });
      expect(
        (await olderControls().getProbeAttempts()).filter(
          attempt => attempt.payload.reservationId === 'rsv_42',
        ),
      ).toMatchObject([{ finished: false }]);
    } finally {
      await env.PINNED_PROVIDER.put('release/rsv_42', 'ready');
    }
    await expect
      .poll(
        async () =>
          (await source().getServiceCommand({ serviceIndex: 3 })).result,
        window,
      )
      .toMatchObject({
        success: {
          id: slow.externalCommandId,
          payload: JSON.stringify({
            reservationId: 'rsv_42',
            observation: 'completed',
          }),
        },
      });
    await expect
      .poll(() => getRepoRows(repo, 'externalInvocations'), window)
      .toEqual([]);
    expect((await repo.enqueueInvocation(slow)).result).toEqual({
      _tag: 'Success',
      success: { acknowledgedEnqueueIndex: 2 },
    });
    expect(await olderControls().getProbeAttempts()).toHaveLength(2);
  }, 70_000);

  it('recovers the durable phase and resends the exact continuation after a lost acknowledgement', async () => {
    const repo = await getRepo();
    const control = getRepoControl();
    const write = probe(1, 'rsv_repeat_write', 'success');
    const rows = () => getRepoRows(repo, 'externalInvocations');
    const providerCalls = () => olderControls().getProbeAttempts();
    await retainAssignments(write);
    const activationId = await control.getActivationId();
    await control.setInvocationFault('claim');
    expect((await repo.enqueueInvocation(write)).result._tag).toBe('Success');
    await expect
      .poll(rows, window)
      .toMatchObject([
        { status: 'queued', externalCommandId: write.externalCommandId },
      ]);
    expect(await providerCalls()).toEqual([]);
    await control.setInvocationFault('outcome');
    const errorsBeforeOutcome = (await control.readBackgroundErrors()).length;
    await control.runInvocationAlarm();
    await expect
      .poll(async () => (await control.readBackgroundErrors()).length, window)
      .toBeGreaterThan(errorsBeforeOutcome);
    await expect
      .poll(rows, window)
      .toMatchObject([
        { status: 'running', externalOutcome: null, submission: null },
      ]);
    expect(await control.readInvocationAlarm()).not.toBeNull();
    expect(await control.getActivationId()).toBe(activationId);
    expect(await olderControls().getProbePayloadBuilds()).toEqual([]);
    await control.setInvocationFault('submission');
    await control.runInvocationAlarm();
    await expect
      .poll(rows, window)
      .toMatchObject([{ status: 'observed', submission: null }]);
    const calls = await providerCalls();
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) expect(call.payload).toEqual(write.payload);
    expect(
      await (
        await env.PINNED_PROVIDER.get('reservation/rsv_repeat_write')
      )?.json(),
    ).toEqual(write.payload);

    const admit = ServiceChain.prototype.admitExternalContinuation;
    let loseReply = true;
    using admissions = vi
      .spyOn(ServiceChain.prototype, 'admitExternalContinuation')
      .mockImplementation(async function (this: ServiceChain, submission) {
        const reply = await admit.call(this, submission);
        if (reply.result._tag === 'Success' && loseReply)
          throw new Error('Lost admission reply');
        return reply;
      });
    await control.setInvocationFault(null);
    await control.runInvocationAlarm();
    await expect
      .poll(() => control.readBackgroundErrors(), window)
      .toEqual(
        expect.arrayContaining([
          expect.stringContaining('Lost admission reply'),
        ]),
      );
    const stored = await rows();
    expect(stored).toMatchObject([{ status: 'submitting' }]);
    const builds = await olderControls().getProbePayloadBuilds();
    const admitted = (await source().getServiceCommand({ serviceIndex: 2 }))
      .result;
    expect(admitted).toMatchObject({
      success: {
        id: write.externalCommandId,
        payload: JSON.stringify({
          reservationId: 'rsv_repeat_write',
          observation: 'completed',
        }),
      },
    });
    loseReply = false;
    await control.runInvocationAlarm();
    await expect.poll(rows, window).toEqual([]);
    expect(admissions.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const [submission] of admissions.mock.calls)
      expect(submission).toEqual(admissions.mock.calls[0]?.[0]);
    expect(await rows()).toEqual([]);
    expect(await providerCalls()).toEqual(calls);
    expect(await olderControls().getProbePayloadBuilds()).toEqual(builds);
    expect(
      (await source().getServiceCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({ success: { id: write.externalCommandId } });
    expect(
      (await source().getServiceCommand({ serviceIndex: 3 })).result,
    ).toEqual({ _tag: 'Success', success: null });
  });

  it('keeps a conflicting submission while an independent provider failure reaches its declared mapper', async () => {
    const repo = await getRepo();
    const conflict = probe(1, 'rsv_conflict', 'success');
    const refused = probe(2, 'rsv_refused', 'failure');
    await retainAssignments(conflict, refused);
    const original = await source().admitExternalContinuation({
      parentServiceIndex: 1,
      failure: null,
      command: {
        kind: 'system',
        serviceName: 'reservations',
        serviceVersion: 1,
        commandName: 'completeReservationProbe',
        contractVersion: 1,
        id: conflict.externalCommandId,
        payload: JSON.stringify({
          reservationId: 'rsv_conflict',
          observation: 'different content',
        }),
      },
    });
    expect(original.result).toMatchObject({ success: { serviceIndex: 2 } });
    expect((await repo.enqueueInvocation(conflict)).result._tag).toBe(
      'Success',
    );
    const rows = () => getRepoRows(repo, 'externalInvocations');
    await expect
      .poll(rows, window)
      .toMatchObject([
        { status: 'conflict', externalCommandId: conflict.externalCommandId },
      ]);
    const [retained] = await rows();
    expect(retained?.submission).toBeTruthy();
    expect(
      (await repo.inspectInvocation(conflict.externalCommandId)).result,
    ).toMatchObject({
      success: {
        invocation: {
          status: 'conflict',
          conflict: {
            code: 'external-continuation-content-conflict',
            extra: {
              serviceName: 'reservations',
              serviceVersion: 1,
              externalCommandId: conflict.externalCommandId,
              serviceIndex: 2,
            },
          },
        },
      },
    });
    expect((await repo.enqueueInvocation(refused)).result._tag).toBe('Success');
    await expect
      .poll(
        async () =>
          (await source().getServiceCommand({ serviceIndex: 3 })).result,
        window,
      )
      .toMatchObject({
        success: {
          id: refused.externalCommandId,
          payload: JSON.stringify({
            reservationId: 'rsv_refused',
            observation: 'external-request-failed',
          }),
        },
      });
    await getRepoControl().runInvocationAlarm();
    expect(await rows()).toEqual([retained]);
    expect(await olderControls().getProbeAttempts()).toHaveLength(2);
  });
});

it('admits an external continuation once and compares its original mapper failure after compaction', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  expect(
    (
      await source.executeDirectSystemCommand({
        command: {
          kind: 'system',
          serviceName: 'reservations',
          serviceVersion: 1,
          commandName: 'createReservation',
          contractVersion: 1,
          payload: JSON.stringify({
            reservationId: 'rsv_redelivery',
            expiresAt: 1,
          }),
        },
      })
    ).result._tag,
  ).toBe('Success');
  const command = {
    id: 'cmd_failed_continuation',
    kind: 'system',
    serviceName: 'reservations',
    serviceVersion: 1,
    commandName: 'recordReservationObservation',
    contractVersion: 1,
    payload: null,
  } as const;
  const failure = {
    _tag: 'ZerospinError',
    code: 'external-continuation-payload-failed',
    message: 'Mapping failed',
    status: null,
    extra: null,
  } as const;
  const submission = { parentServiceIndex: 1, command, failure };
  await runInDurableObject(source, ({ db, schema }) => {
    db.insert(schema.externalOperationOutbox)
      .values({
        externalCommandId: command.id,
        parentServiceIndex: 1,
        serviceVersion: 1,
        externalContractName: 'recordReservationWork',
        externalContractVersion: 1,
        payload: '{}',
        timeoutMs: 30_000,
        foreground: true,
        attemptDeadline: Date.now() + 60_000,
      })
      .run();
    db.run(
      sql`CREATE TRIGGER hold_child_outcome BEFORE UPDATE OF outcome ON commands WHEN OLD.id = 'cmd_failed_continuation' BEGIN SELECT RAISE(ABORT, 'hold-child-outcome'); END`,
    );
  });
  expect(
    (
      await source.admitExternalContinuation({
        ...submission,
        parentServiceIndex: 7,
      })
    ).result,
  ).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'external-continuation-assignment-mismatch' },
  });
  expect((await source.admitExternalContinuation(submission)).result).toEqual({
    _tag: 'Success',
    success: { serviceIndex: 2 },
  });
  for (const history of ['retained', 'published']) {
    if (history === 'published') {
      await runInDurableObject(source, ({ db }) => {
        db.run(sql`DROP TRIGGER hold_child_outcome`);
      });
      expect((await source.executeCommandsThrough(2)).result._tag).toBe(
        'Success',
      );
      await expect
        .poll(() =>
          runInDurableObject(
            source,
            ({ db, schema }) =>
              db.select().from(schema.finalizedPosition).get()
                ?.compactedThroughIndex,
          ),
        )
        .toBe(2);
    }
    expect((await source.admitExternalContinuation(submission)).result).toEqual(
      { _tag: 'Success', success: { serviceIndex: 2 } },
    );
    for (const changed of [
      { ...submission, failure: { ...failure, message: 'Different' } },
      { ...submission, command: { ...command, contractVersion: 2 } },
    ]) {
      expect(
        (await source.admitExternalContinuation(changed)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: {
          code: 'external-continuation-content-conflict',
          extra: {
            serviceIndex: 2,
            serviceVersion: 1,
            externalCommandId: command.id,
          },
        },
      });
    }
  }
});

it('evaluates the original and each external descendant before the foreground call returns', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const outcome = await source.executeDirectSystemCommand({
    command: {
      commandName: 'performReservationWork',
      contractVersion: 1,
      serviceName: 'reservations',
      serviceVersion: 1,
      kind: 'system',
      payload: JSON.stringify({
        reservationId: 'rsv_foreground',
        expiresAt: 45,
        mode: 'success',
      }),
    },
  });
  expect(outcome.result).toMatchObject({
    _tag: 'Success',
    success: { result: { _tag: 'Success' } },
  });
  expect(await getReservationWorkRequests()).toEqual([
    'rsv_foreground',
    'rsv_foreground_child',
  ]);
  expect(
    (await source.getServiceCommand({ serviceIndex: 3 })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: {
      commandName: 'recordReservationObservation',
      outcome: { result: { _tag: 'Success' } },
    },
  });
});

it('follows the stable child when recovery finishes before the foreground caller reads the outbox', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const repo = getRepoControl();
  await repo.holdParentEvaluation(true);
  const foreground = source.executeDirectSystemCommand({
    command: {
      commandName: 'performReservationWork',
      contractVersion: 1,
      serviceName: 'reservations',
      serviceVersion: 1,
      kind: 'system',
      payload: JSON.stringify({
        reservationId: 'rsv_recovered',
        expiresAt: 45,
        mode: 'success',
      }),
    },
  });
  try {
    await expect
      .poll(() =>
        runInDurableObject(
          source,
          ({ db, schema }) =>
            db.select().from(schema.externalOperationOutbox).all().length,
        ),
      )
      .toBe(1);
    await runInDurableObject(source, async chain => {
      chain.db
        .update(chain.schema.externalOperationOutbox)
        .set({ attemptDeadline: Date.now() })
        .run();
      await chain.onAlarm();
    });
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
    expect(await getReservationWorkRequests()).toEqual(['rsv_recovered']);
  } finally {
    await repo.holdParentEvaluation(false);
  }
  expect((await foreground).result).toMatchObject({
    _tag: 'Success',
    success: { result: { _tag: 'Success' } },
  });
});

it('an expired foreground call cannot reuse an in-flight recovery request’s later deadline', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const repo = getRepoControl();
  await repo.holdParentEvaluation(true);
  const foreground = source.executeDirectSystemCommand({
    command: {
      commandName: 'performReservationWork',
      contractVersion: 1,
      serviceName: 'reservations',
      serviceVersion: 1,
      kind: 'system',
      payload: JSON.stringify({
        reservationId: 'rsv_recovery_budget',
        expiresAt: 1,
        mode: 'noop',
      }),
    },
  });
  try {
    await expect
      .poll(() =>
        runInDurableObject(
          source,
          ({ db, schema }) =>
            db.select().from(schema.externalOperationOutbox).all().length,
        ),
      )
      .toBe(1);
    const recovered = runInDurableObject(source, async chain => {
      chain.db
        .update(chain.schema.externalOperationOutbox)
        .set({ attemptDeadline: Date.now(), timeoutMs: 60_000 })
        .run();
      await chain.onAlarm();
    });
    await expect
      .poll(async () =>
        (await readProbeAttempts()).some(({ finalizing }) => finalizing),
      )
      .toBe(true);
    try {
      await repo.holdParentEvaluation(false);
      expect((await foreground).result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'external-foreground-attempt-expired' },
      });
      expect(await readProbeAttempts()).toHaveLength(1);
    } finally {
      await olderControls().releaseProbeFinalizer('rsv_recovery_budget');
      await recovered;
    }
    expect((await source.executeCommandsThrough(2)).result._tag).toBe(
      'Success',
    );
  } finally {
    await repo.holdParentEvaluation(false);
  }
});

it('recovers a disconnected administrative caller’s outstanding foreground request under the stable child ID', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const response = await SELF.fetch('https://instance.test', {
    headers: { Upgrade: 'websocket' },
  });
  const socket = response.webSocket;
  if (!socket) throw new Error('Expected the administrative RPC WebSocket');
  socket.accept();
  using gateway = newWebSocketRpcSession<ISystemGatewayRpc>(socket);
  using api = await gateway.getSystemApi({ zerospinSecretKey: 'sk_dev' });
  const pendingCall = Promise.resolve(
    api.executeServiceCommand({
      traceContext: null,
      args: [
        {
          command: {
            commandName: 'performReservationWork',
            contractVersion: 1,
            serviceName: 'reservations',
            serviceVersion: 1,
            kind: 'system',
            payload: JSON.stringify({
              reservationId: 'rsv_uncertain_disconnect_timeout',
              expiresAt: 1,
              mode: 'noop',
            }),
          },
        },
      ],
    }),
  );
  const disconnected = expect(pendingCall).rejects.toThrow();
  await expect
    .poll(async () =>
      (await readProbeAttempts()).map(({ payload }) => payload.mode),
    )
    .toEqual(['timeout']);
  const pending = await runInDurableObject(source, ({ db, schema }) =>
    db.select().from(schema.externalOperationOutbox).get(),
  );
  if (!pending?.foreground || !pending.attemptDeadline) {
    throw new Error('Expected a reserved foreground operation');
  }
  expect(pending.externalOutcome).toBeNull();
  expect(pending.attemptDeadline).toBeGreaterThan(Date.now());
  socket.close(1000, 'caller disconnected');
  await disconnected;
  await evictDurableObject(source);
  const reservation = await runInDurableObject(
    source,
    async ({ db, schema }, { storage }) => ({
      pending: db.select().from(schema.externalOperationOutbox).get(),
      wake: await storage.getAlarm(),
    }),
  );
  expect(reservation.wake).not.toBeNull();
  expect(reservation.pending).toMatchObject({
    externalCommandId: pending.externalCommandId,
    externalOutcome: null,
  });
  await scheduler.wait(Math.max(0, pending.attemptDeadline - Date.now()));
  await runDurableObjectAlarm(source);
  await expect
    .poll(
      async () => (await source.getServiceCommand({ serviceIndex: 2 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        id: pending.externalCommandId,
        commandName: 'rejectProbeObservation',
        outcome: { result: { _tag: 'Failure' } },
      },
    });
  expect(
    (await source.getServiceCommand({ serviceIndex: 3 })).result,
  ).toMatchObject({ _tag: 'Success', success: null });
  expect(await readProbeAttempts()).toMatchObject([
    { payload: { mode: 'timeout' } },
    { payload: { mode: 'success' } },
  ]);
});

it('preserves a recovery wake for appends during a batch and skips a live foreground reservation', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  await runInDurableObject(source, async (chain, { storage }) => {
    const outbox = chain.schema.externalOperationOutbox;
    const foregroundDeadline = Date.now() + 60_000;
    chain.db
      .insert(outbox)
      .values([
        {
          externalCommandId: 'cmd_foreground',
          externalContractName: 'probeReservationWork',
          externalContractVersion: 1,
          parentServiceIndex: 1,
          serviceVersion: 1,
          timeoutMs: 500,
          foreground: true,
          attemptDeadline: foregroundDeadline,
          payload: JSON.stringify({
            reservationId: 'rsv_reserved',
            mode: 'success',
            finalizer: false,
          }),
        },
        {
          externalCommandId: 'cmd_held',
          externalContractName: 'probeReservationWork',
          externalContractVersion: 1,
          parentServiceIndex: 1,
          serviceVersion: 1,
          timeoutMs: 60_000,
          payload: JSON.stringify({
            reservationId: 'rsv_held',
            mode: 'success',
            finalizer: true,
          }),
        },
      ])
      .run();
    const batch = chain.onAlarm();
    await expect
      .poll(async () =>
        (await readProbeAttempts()).some(attempt => attempt.finalizing),
      )
      .toBe(true);
    const added = await chain.admitDirectSystemCommand({
      command: {
        commandName: 'performReservationWork',
        contractVersion: 1,
        serviceName: 'reservations',
        serviceVersion: 1,
        kind: 'system',
        payload: JSON.stringify({
          reservationId: 'rsv_appended',
          expiresAt: 4,
          mode: 'success',
        }),
      },
    });
    expect(added.result._tag).toBe('Success');
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    await olderControls().releaseProbeFinalizer('rsv_held');
    await batch;
    expect(await getReservationWorkRequests()).toEqual([]);
    expect(
      (await readProbeAttempts()).map(attempt => attempt.payload.reservationId),
    ).toEqual(['rsv_held']);
    expect(await storage.getAlarm()).not.toBeNull();
    await chain.onAlarm();
    expect(await getReservationWorkRequests()).toEqual(['rsv_appended']);
    expect(chain.db.select().from(outbox).all()).toMatchObject([
      { externalCommandId: 'cmd_foreground' },
    ]);
    vi.spyOn(Date, 'now').mockReturnValue(foregroundDeadline);
    await chain.onAlarm();
    expect(
      (await readProbeAttempts()).map(attempt => attempt.payload.reservationId),
    ).toEqual(['rsv_held', 'rsv_reserved']);
    expect(chain.db.select().from(outbox).all()).toEqual([]);
  });
});

it('retries uncertain errors and timeouts under the same child IDs without recording a failure observation', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  await runInDurableObject(source, async chain => {
    const outbox = chain.schema.externalOperationOutbox;
    for (const mode of ['failure', 'timeout'] as const) {
      chain.db
        .insert(outbox)
        .values({
          externalCommandId: `cmd_uncertain_${mode}`,
          externalContractName: 'failingProbe',
          externalContractVersion: 1,
          serviceVersion: 1,
          timeoutMs: 350,
          parentServiceIndex: 1,
          payload: JSON.stringify({ reservationId: `rsv_uncertain_${mode}` }),
        })
        .run();
    }
    await expect(chain.onAlarm()).rejects.toThrow();
    const pending = chain.db.select().from(outbox).all();
    expect(pending).toHaveLength(2);
    expect(
      pending.every(
        row => row.externalOutcome === null && row.attemptDeadline !== null,
      ),
    ).toBe(true);
    expect(
      chain.db.select().from(chain.schema.admissionPosition).get()?.lastIndex ??
        0,
    ).toBe(0);
    vi.spyOn(Date, 'now').mockReturnValue(
      Math.max(...pending.map(row => row.attemptDeadline ?? 0)),
    );
    await chain.onAlarm();
    expect(chain.db.select().from(outbox).all()).toEqual([]);
  });
  const attempts = await readProbeAttempts();
  expect(attempts.map(({ payload }) => payload.mode).sort()).toEqual([
    'failure',
    'success',
    'success',
    'timeout',
  ]);
  for (const serviceIndex of [1, 2]) {
    expect(
      (await source.getServiceCommand({ serviceIndex })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        id: expect.stringMatching(/^cmd_uncertain_(failure|timeout)$/),
        commandName: 'rejectProbeObservation',
      },
    });
  }
});

it('advances past a full batch of blocked continuation admissions', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  await runInDurableObject(source, async chain => {
    const outbox = chain.schema.externalOperationOutbox;
    for (let i = 0; i < 9; i++) {
      chain.db
        .insert(outbox)
        .values({
          externalCommandId: `cmd_batch_${i}`,
          externalContractName: 'recordReservationWork',
          externalContractVersion: 1,
          serviceVersion: 1,
          timeoutMs: 500,
          parentServiceIndex: 1,
          payload: JSON.stringify({ reservationId: `rsv_batch_${i}` }),
          externalOutcome: JSON.stringify({
            _tag: 'Success',
            success: null,
            recordedAt: new Date().toISOString(),
          }),
        })
        .run();
    }
    chain.db
      .run(sql`CREATE TRIGGER fixture_block_admission BEFORE DELETE ON externalOperationOutbox
      WHEN OLD.externalCommandId <> 'cmd_batch_8' BEGIN SELECT RAISE(ABORT,'blocked'); END`);
    try {
      await expect(chain.onAlarm()).rejects.toBeDefined();
      expect(chain.db.select().from(outbox).all()).toHaveLength(9);
      await expect(chain.onAlarm()).rejects.toBeDefined();
      const remaining = chain.db.select().from(outbox).all();
      expect(remaining).toHaveLength(8);
      expect(
        remaining.some(row => row.externalCommandId === 'cmd_batch_8'),
      ).toBe(false);
    } finally {
      chain.db.run(sql`DROP TRIGGER fixture_block_admission`);
    }
    expect(await getReservationWorkRequests()).toEqual([]);
  });
});

it('records the ordinary continuation refusal as its own outcome', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  await runInDurableObject(source, ({ db, schema }) => {
    db.insert(schema.externalOperationOutbox)
      .values({
        externalCommandId: 'cmd_external_failure_probe',
        externalContractName: 'failingProbe',
        externalContractVersion: 1,
        serviceVersion: 1,
        timeoutMs: 500,
        parentServiceIndex: 1,
        payload: JSON.stringify({ reservationId: 'rsv_external_failure' }),
      })
      .run();
  });
  await runInDurableObject(source, instance => instance.onAlarm());
  await expect
    .poll(
      async () => (await source.getServiceCommand({ serviceIndex: 1 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        id: 'cmd_external_failure_probe',
        kind: 'system',
        commandName: 'rejectProbeObservation',
        payload: JSON.stringify({ reservationId: 'rsv_external_failure' }),
        outcome: {
          result: {
            _tag: 'Failure',
            failure: { code: 'fixture-continuation-failed' },
          },
        },
      },
    });
  await runInDurableObject(source, async instance => {
    await instance.onAlarm();
    const { db, schema } = instance;
    expect(db.select().from(schema.admissionPosition).get()?.lastIndex).toBe(1);
    expect(db.select().from(schema.externalOperationOutbox).all()).toEqual([]);
  });
});

it('recovers an invalid mapped payload without repeating its request or mapper', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const archive = await Effect.runPromise(
    getServiceVersionArchive({ key: { ...fixture, firstServiceIndex: 1 } }),
  );
  const id = 'cmd_invalid_mapped_payload';
  const reservationId = 'rsv_invalid_mapped_payload';
  const failure = { code: 'encode-command-payload-failed' };
  await runInDurableObject(source, async (instance, state) => {
    const { db, schema } = instance;
    db.insert(schema.externalOperationOutbox)
      .values({
        externalCommandId: id,
        externalContractName: 'probeReservationWork',
        externalContractVersion: 1,
        serviceVersion: 1,
        timeoutMs: 500,
        parentServiceIndex: 1,
        payload: JSON.stringify({
          reservationId,
          mode: 'success',
          finalizer: false,
        }),
      })
      .run();
    db.run(
      sql`CREATE TRIGGER fixture_mapper_failure BEFORE DELETE ON externalOperationOutbox BEGIN SELECT RAISE(ABORT, 'fixture-mapper-failure-admission'); END`,
    );
    await expect(instance.onAlarm()).rejects.toBeDefined();
    const pending = db.select().from(schema.externalOperationOutbox).get();
    expect(pending?.externalCommandId).toBe(id);
    expect(JSON.parse(pending?.externalOutcome ?? 'null')).toMatchObject({
      _tag: 'Success',
      success: null,
    });
    expect(JSON.parse(pending?.continuationFailure ?? 'null')).toMatchObject({
      commandName: 'completeReservationProbe',
      contractVersion: 1,
      payload: null,
      failure,
    });
    expect(db.select().from(schema.commands).all()).toEqual([]);
    expect(await readProbeAttempts()).toHaveLength(1);
    expect(await olderControls().getProbePayloadBuilds()).toEqual([
      reservationId,
    ]);
    await state.storage.deleteAlarm();
    db.run(sql`DROP TRIGGER fixture_mapper_failure`);
  });

  await evictDurableObject(source);
  await runInDurableObject(source, instance => instance.onAlarm());
  await expect
    .poll(
      async () => (await source.getServiceCommand({ serviceIndex: 1 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        id,
        commandName: 'completeReservationProbe',
        contractVersion: 1,
        serviceVersion: 1,
        payload: null,
        outcome: {
          result: { _tag: 'Failure', failure },
          finalizedAt: expect.any(Date),
        },
      },
    });
  await expect
    .poll(async () =>
      (await getRepoRows(archive, 'commands')).find(
        row => row.serviceIndex === 1,
      ),
    )
    .toMatchObject({ id, payload: null, operations: '[]' });

  await runInDurableObject(source, async instance => {
    await instance.onAlarm();
    const { db, schema } = instance;
    expect(db.select().from(schema.admissionPosition).get()?.lastIndex).toBe(1);
    expect(db.select().from(schema.externalOperationOutbox).all()).toEqual([]);
  });
  expect(await readProbeAttempts()).toHaveLength(1);
  expect(await olderControls().getProbePayloadBuilds()).toEqual([
    reservationId,
  ]);
}, 20_000);

it('settles independent requests after finalizers and retries retained observation admission after restart', async () => {
  // The release Workers' probe deadline must stay paused during finalizer coordination.
  await Promise.all([
    olderControls().holdProbeDeadlines(),
    newerControls().holdProbeDeadlines(),
  ]);
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_000);
  let source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const firstId = 'cmd_external_1';
  const secondId = 'cmd_external_2';
  await runInDurableObject(source, ({ db, schema }) => {
    db.insert(schema.externalOperationOutbox)
      .values(
        [1, 2].map(
          (version): typeof schema.externalOperationOutbox.$inferInsert => ({
            externalCommandId: version === 1 ? firstId : secondId,
            externalContractName: 'probeReservationWork',
            externalContractVersion: version,
            serviceVersion: version,
            timeoutMs: 500,
            parentServiceIndex: 1,
            payload: JSON.stringify({
              reservationId: `rsv_external_${version}`,
              mode: 'success',
              finalizer: version === 1,
            }),
          }),
        ),
      )
      .run();
  });
  const frozen = await runInDurableObject(source, ({ db, schema }) =>
    db.select().from(schema.externalOperationOutbox).all(),
  );
  expect(frozen.map(row => row.serviceVersion)).toEqual([1, 2]);
  await runInDurableObject(source, async (instance, { storage }) => {
    const { db, schema } = instance;
    let alarmSettled = false;
    const alarm = instance.onAlarm().finally(() => {
      alarmSettled = true;
    });
    await expect
      .poll(
        async () =>
          (await olderControls().getProbeAttempts()).some(
            attempt =>
              attempt.payload.reservationId === 'rsv_external_1' &&
              attempt.finalizing,
          ),
        { interval: 0 },
      )
      .toBe(true);
    await expect
      .poll(
        async () =>
          (await instance.getServiceCommand({ serviceIndex: 1 })).result,
        { interval: 0 },
      )
      .toMatchObject({
        _tag: 'Success',
        success: {
          id: secondId,
          serviceVersion: 2,
          commandName: 'completeReservationProbe',
          contractVersion: 2,
          kind: 'system',
          payload: JSON.stringify({
            reservationId: 'rsv_external_2',
            observation: 'provider 2',
            providerVersion: 2,
          }),
        },
      });
    expect(
      db
        .select()
        .from(schema.commands)
        .all()
        .some(row => row.id === firstId),
    ).toBe(false);
    db.run(sql`
      CREATE TRIGGER fixture_external_delete BEFORE DELETE ON externalOperationOutbox
      BEGIN SELECT RAISE(ABORT, 'fixture-settlement-delete'); END
    `);
    await storage.deleteAlarm();
    const heldDuringRequest = !alarmSettled;
    await olderControls().releaseProbeFinalizer('rsv_external_1');
    await alarm.catch(() => undefined);
    expect(heldDuringRequest).toBe(true);
    await expect
      .poll(
        async () =>
          (await olderControls().getProbeAttempts()).find(
            attempt => attempt.payload.reservationId === 'rsv_external_1',
          )?.finished,
        { interval: 0 },
      )
      .toBe(true);
    await expect.poll(() => storage.getAlarm(), { interval: 0 }).not.toBeNull();
    const pending = db.select().from(schema.externalOperationOutbox).all();
    expect(pending).toEqual(
      frozen
        .filter(row => row.externalCommandId === firstId)
        .map(row => ({ ...row, externalOutcome: expect.any(String) })),
    );
    db.run(sql`DROP TRIGGER fixture_external_delete`);
    await storage.deleteAlarm();
  });
  await evictDurableObject(source);
  source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  await runInDurableObject(source, async instance => {
    const { db, schema } = instance;
    // The durable observation is retried as admission; the provider request and finalizer do not run twice.
    await instance.onAlarm();
    expect(
      (await olderControls().getProbeAttempts()).filter(
        attempt => attempt.payload.reservationId === 'rsv_external_1',
      ),
    ).toHaveLength(1);
    await expect
      .poll(() => db.select().from(schema.externalOperationOutbox).all(), {
        interval: 0,
      })
      .toEqual([]);
    const completed = await Promise.all(
      [1, 2].map(async serviceIndex => {
        const result = (await instance.getServiceCommand({ serviceIndex }))
          .result;
        if (result._tag !== 'Success' || result.success === null) {
          expect.fail('Expected retained external command');
        }
        return result.success;
      }),
    );
    expect(completed.filter(command => command.id === firstId)).toMatchObject([
      {
        serviceVersion: 1,
        contractVersion: 1,
        commandName: 'completeReservationProbe',
        kind: 'system',
        payload: JSON.stringify({
          reservationId: 'rsv_external_1',
          observation: 'completed',
        }),
      },
    ]);
    const first = completed.find(command => command.id === firstId);
    expect(first).not.toHaveProperty('claims');
    expect(first).not.toHaveProperty('nodeId');
    expect(db.select().from(schema.externalOperationOutbox).all()).toEqual([]);
  });
  expect(await readProbeAttempts()).toHaveLength(2);
}, 20_000);

it('records request, response and timeout failures at the attempt deadline', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  await runInDurableObject(source, ({ db, schema }) => {
    db.insert(schema.externalOperationOutbox)
      .values(
        ['failure', 'invalid-response', 'timeout'].map(
          (
            mode,
            index,
          ): typeof schema.externalOperationOutbox.$inferInsert => ({
            externalCommandId: `cmd_external_failure_${index}`,
            externalContractName: 'probeReservationWork',
            externalContractVersion: 1,
            serviceVersion: 1,
            timeoutMs: 500,
            parentServiceIndex: 1,
            payload: JSON.stringify({
              reservationId: `rsv_external_${mode}`,
              mode,
              finalizer: mode === 'timeout',
            }),
          }),
        ),
      )
      .run();
  });
  await runInDurableObject(source, async instance => {
    const { db, schema } = instance;
    const alarm = instance.onAlarm();
    await expect
      .poll(
        async () =>
          (await olderControls().getProbeAttempts()).find(
            attempt => attempt.payload.mode === 'timeout',
          )?.finalizing,
      )
      .toBe(true);
    await expect
      .poll(() => db.select().from(schema.admissionPosition).get()?.lastIndex)
      .toBe(3);

    const timeout = (await olderControls().getProbeAttempts()).find(
      attempt => attempt.payload.mode === 'timeout',
    );
    expect(timeout?.finished).toBe(false);
    await alarm;
    expect(await readProbeAttempts()).toHaveLength(3);
    await olderControls().releaseProbeFinalizer('rsv_external_timeout');
    await expect
      .poll(() => db.select().from(schema.externalOperationOutbox).all())
      .toEqual([]);

    const externalCommands = await Promise.all(
      [1, 2, 3].map(async serviceIndex => {
        const result = (await instance.getServiceCommand({ serviceIndex }))
          .result;
        if (result._tag !== 'Success' || result.success === null) {
          expect.fail('Expected retained external command');
        }
        return result.success;
      }),
    );
    expect(externalCommands).toHaveLength(3);
    for (const command of externalCommands) {
      expect(command).not.toHaveProperty('claims');
      expect(command).not.toHaveProperty('nodeId');
      expect(command).toMatchObject({
        serviceVersion: 1,
        contractVersion: 1,
        kind: 'system',
        commandName: 'completeReservationProbe',
        payload: expect.stringContaining(
          '"observation":"external-request-failed"',
        ),
      });
    }
  });
}, 20_000);

it('retains unavailable exact release, contract and payload without falling back to release 2', async () => {
  // Inspect the recovery deadline before a native alarm can consume it.
  const now = Date.now() + 86_400_000;
  vi.spyOn(Date, 'now').mockReturnValue(now);
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const original = await runInDurableObject(source, ({ db, schema }) => {
    // Keep recovery from consuming the request before the unavailable-code checks begin.
    db.insert(schema.externalOperationOutbox)
      .values({
        externalCommandId: 'cmd_external_exact',
        externalContractName: 'probeReservationWork',
        externalContractVersion: 1,
        serviceVersion: 3,
        timeoutMs: 500,
        parentServiceIndex: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_external_exact',
          mode: 'success',
          finalizer: false,
        }),
      })
      .run();
    const row = db.select().from(schema.externalOperationOutbox).get();
    if (row === undefined) throw new Error('Pending request missing');
    return { ...row, serviceVersion: 1 };
  });
  for (const change of [
    { serviceVersion: 3 },
    { externalContractVersion: 2 },
    { payload: '{}' },
  ]) {
    const pending = { ...original, ...change };
    await runInDurableObject(source, ({ db, schema }) => {
      db.update(schema.externalOperationOutbox).set(pending).run();
    });
    await runInDurableObject(source, async (instance, { storage }) => {
      await expect(instance.onAlarm()).rejects.toBeDefined();
      expect(await storage.getAlarm()).toBe(now + 1_000);
    });
    expect(
      await runInDurableObject(source, ({ db, schema }) =>
        db.select().from(schema.externalOperationOutbox).all(),
      ),
    ).toEqual([{ ...pending, attemptDeadline: now + pending.timeoutMs }]);
    expect(
      await runInDurableObject(source, ({ db, schema }) =>
        db.select().from(schema.commands).all(),
      ),
    ).toEqual([]);
    expect(await readProbeAttempts()).toEqual([]);
  }
  await runInDurableObject(source, ({ db, schema }) => {
    db.update(schema.externalOperationOutbox).set(original).run();
  });
  await runInDurableObject(source, instance => instance.onAlarm());
  await expect
    .poll(() =>
      runInDurableObject(source, ({ db, schema }) =>
        db.select().from(schema.externalOperationOutbox).all(),
      ),
    )
    .toEqual([]);
  expect(
    (await readProbeAttempts()).map(({ contractVersion, payload }) => ({
      contractVersion,
      payload,
    })),
  ).toEqual([{ contractVersion: 1, payload: JSON.parse(original.payload) }]);
}, 20_000);

const authoredReservationWork = (
  nodeId: string,
  reservationId: `rsv_${string}`,
) =>
  Schema.decodeUnknownSync(EncodedServiceCommandSchema)({
    id: makeNodeCommandId(nodeId, 1),
    commandName: 'performReservationWork',
    contractVersion: 1,
    payload: JSON.stringify({
      reservationId,
      expiresAt: 60_000,
      mode: 'externalExtension',
    }),
    serviceName: 'reservations',
    serviceVersion: 1,
    kind: 'actor',
    actorName: 'operator',
    actorVersion: 1,
    claims: { userId: 'one', department: 'billing' },
    nodeId,
    sessionName: 'operator',
    pushIndex: 1,
  });

it('recovers an authored external request across original receipt, observation admission and external command commit failures', async () => {
  let source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const repoControl = getRepoControl();
  let repo = await getRepo();
  const history = await getHistory();
  const original = authoredReservationWork(
    'node_authored_external',
    'rsv_authored_external',
  );
  const evaluationsBefore = await getReservationWorkEvaluations();
  await runInDurableObject(source, async (instance, state) => {
    const { db, schema } = instance;
    db.run(
      sql`CREATE TRIGGER fixture_original_external BEFORE INSERT ON externalOperationOutbox BEGIN SELECT RAISE(ABORT, 'fixture-original-external'); END`,
    );
    const originalBackground = createExecutionContext();
    const acknowledgementFailures: unknown[] = [];
    const native = state.waitUntil;
    state.waitUntil = promise => {
      const handled = promise.catch(error => {
        expect(error).toMatchObject({ code: 'outbox-acknowledgement-failed' });
        acknowledgementFailures.push(error);
      });
      originalBackground.waitUntil(handled);
      native.call(state, handled);
    };
    try {
      expect(
        (await instance.admitFromServiceNode({ commands: [original] })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: [{ id: original.id, pushIndex: 1 }],
      });
      await waitOnExecutionContext(originalBackground);
      expect(acknowledgementFailures.length).toBeGreaterThan(0);
      expect(
        db
          .select({
            serviceIndex: schema.commands.serviceIndex,
            outcome: schema.commands.outcome,
          })
          .from(schema.commands)
          .all(),
      ).toEqual([{ serviceIndex: 1, outcome: null }]);
      expect(db.select().from(schema.externalOperationOutbox).all()).toEqual(
        [],
      );
      expect(await getReservationWorkRequests()).toEqual([]);
      db.run(sql`DROP TRIGGER fixture_original_external`);
      await state.storage.deleteAlarm();
    } finally {
      state.waitUntil = native;
    }
  });
  const firstRepoActivation = await repoControl.getActivationId();
  const originalState = await getMaterialization(repo);
  expect(originalState.resources).toMatchObject([
    { id: 'rsv_authored_external', expiresAt: 60_001 },
  ]);
  expect(originalState.head).toMatchObject([{ serviceIndex: 1 }]);
  expect(await getReservationWorkEvaluations()).toBe(evaluationsBefore + 1);
  await expect
    .poll(
      async () =>
        (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
    )
    .toMatchObject({ _tag: 'Success', success: { id: original.id } });
  const retained = (await history.getEvaluatedCommand({ serviceIndex: 1 }))
    .result;
  if (retained._tag !== 'Success' || retained.success === null) {
    expect.fail('Expected the committed original output');
  }
  const evaluated = retained.success;
  expect(
    evaluated.operations.map(operation => [
      operation.operationName,
      operation.operationIndex,
    ]),
  ).toEqual([
    ['create', 0],
    ['external', 1],
    ['update', 2],
  ]);
  const external = evaluated.operations[1];
  if (external?.operationName !== 'external') {
    expect.fail('Expected the authored external operation');
  }

  // Reconstruct only the materializer while its committed head is ahead of the finalized Chain prefix.
  await evictDurableObject(repoControl);
  repo = await getRepo();
  expect(await repoControl.getActivationId()).not.toBe(firstRepoActivation);
  expect(await getMaterialization(repo)).toEqual(originalState);
  {
    using subscriber = await repoControl.executeCommandSubscriber;
    expect(
      (
        await subscriber.receive([
          { ...original, serviceIndex: 1, outcome: null },
        ])
      ).result,
    ).toEqual({ _tag: 'Success', success: [evaluated] });
  }
  expect(await getReservationWorkEvaluations()).toBe(evaluationsBefore + 1);
  expect(
    (await source.getServiceCommand({ serviceIndex: 1 })).result,
  ).toMatchObject({ _tag: 'Success', success: { outcome: null } });
  await runInDurableObject(source, async (instance, state) => {
    const { db, schema } = instance;
    const observed = createExecutionContext();
    const nativeWaitUntil = state.waitUntil;
    const nativeGetAlarm = state.storage.getAlarm;
    let failedRecoveryReads = 0;
    state.storage.getAlarm = async () => {
      if (
        (db.select().from(schema.finalizedPosition).get()?.lastIndex ?? 0) >=
          1 &&
        db.select().from(schema.externalOperationOutbox).get() !== undefined
      ) {
        failedRecoveryReads += 1;
        throw new Error('fixture-after-receipt-arm');
      }
      return nativeGetAlarm.call(state.storage);
    };
    state.waitUntil = promise => {
      const handled = promise.catch(error => {
        expect(String(error)).toContain('fixture-after-receipt-arm');
      });
      observed.waitUntil(handled);
      nativeWaitUntil.call(state, handled);
    };
    try {
      try {
        expect((await instance.executeCommandsThrough(1)).result._tag).toBe(
          'Failure',
        );
      } catch (error) {
        expect(String(error)).toContain('fixture-after-receipt-arm');
      }
      await waitOnExecutionContext(observed);
      expect(failedRecoveryReads).toBeGreaterThan(0);
      expect(db.select().from(schema.finalizedPosition).get()?.lastIndex).toBe(
        1,
      );
      expect(db.select().from(schema.externalOperationOutbox).all()).toEqual([
        {
          externalCommandId: external.externalCommandId,
          externalContractName: 'recordReservationWork',
          externalContractVersion: 1,
          payload: JSON.stringify(external.payload),
          timeoutMs: external.timeoutMs,
          foreground: false,
          attemptDeadline: null,
          parentServiceIndex: 1,
          serviceVersion: 1,
          externalOutcome: null,
          continuationFailure: null,
        },
      ]);
      expect(await getReservationWorkRequests()).toEqual([]);
      expect(await nativeGetAlarm.call(state.storage)).not.toBeNull();
      await state.storage.deleteAlarm();
    } finally {
      state.storage.getAlarm = nativeGetAlarm;
      state.waitUntil = nativeWaitUntil;
    }
  });
  await repoControl.setObservationCommitFault(true);
  await runInDurableObject(source, async (instance, state) => {
    const { db, schema } = instance;
    const requestBackground = createExecutionContext();
    db.run(
      sql`CREATE TRIGGER fixture_authored_observation BEFORE DELETE ON externalOperationOutbox BEGIN SELECT RAISE(ABORT, 'fixture-authored-observation'); END`,
    );
    const native = state.waitUntil;
    state.waitUntil = promise => {
      requestBackground.waitUntil(promise);
      native.call(state, promise);
    };
    try {
      expect((await instance.executeCommandsThrough(1)).result._tag).toBe(
        'Success',
      );
      await expect(instance.onAlarm()).rejects.toBeDefined();
      await waitOnExecutionContext(requestBackground);
      expect(db.select().from(schema.externalOperationOutbox).all()).toEqual([
        {
          externalCommandId: external.externalCommandId,
          externalContractName: 'recordReservationWork',
          externalContractVersion: 1,
          payload: JSON.stringify(external.payload),
          timeoutMs: external.timeoutMs,
          foreground: false,
          attemptDeadline: null,
          parentServiceIndex: 1,
          serviceVersion: 1,
          externalOutcome: expect.any(String),
          continuationFailure: null,
        },
      ]);
      expect(db.select().from(schema.admissionPosition).get()?.lastIndex).toBe(
        1,
      );
      expect(db.select().from(schema.finalizedPosition).get()?.lastIndex).toBe(
        1,
      );
      expect(await getReservationWorkRequests()).toEqual([
        'rsv_authored_external',
      ]);
      expect(await state.storage.getAlarm()).not.toBeNull();
      db.run(sql`DROP TRIGGER fixture_authored_observation`);
      await state.storage.deleteAlarm();
    } finally {
      state.waitUntil = native;
    }
  });
  expect((await source.getServiceCommand({ serviceIndex: 2 })).result).toEqual({
    _tag: 'Success',
    success: null,
  });
  await evictDurableObject(source);
  source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  await runInDurableObject(source, instance => instance.onAlarm());
  await expect
    .poll(
      async () => (await source.getServiceCommand({ serviceIndex: 2 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: { id: external.externalCommandId },
    });
  await runInDurableObject(source, async instance => {
    // The actual alarm retries execution of the already admitted external command while its outer commit is faulted.
    await expect(instance.alarm()).rejects.toBeDefined();
    expect(
      instance.db.select().from(instance.schema.externalOperationOutbox).all(),
    ).toEqual([]);
  });
  const observation = (await source.getServiceCommand({ serviceIndex: 2 }))
    .result;
  if (observation._tag !== 'Success' || observation.success === null) {
    expect.fail('Expected the durably admitted observation');
  }
  expect(observation).toMatchObject({
    _tag: 'Success',
    success: {
      id: external.externalCommandId,
      commandName: 'recordReservationObservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_authored_external',
        observation: 'Success',
      }),
      serviceName: 'reservations',
      serviceVersion: 1,
      kind: 'system',
      outcome: null,
    },
  });
  const requestsAfterObservation = (await getReservationWorkRequests()).length;
  expect(await getMaterialization(repo)).toEqual(originalState);
  expect(
    (await history.getEvaluatedCommand({ serviceIndex: 2 })).result,
  ).toEqual({ _tag: 'Success', success: null });
  await repoControl.setObservationCommitFault(false);
  await evictDurableObject(repoControl);
  repo = await getRepo();
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  await expect
    .poll(
      async () =>
        (await history.getEvaluatedCommand({ serviceIndex: 2 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        id: external.externalCommandId,
        outcome: { result: { _tag: 'Success', success: 'Success' } },
      },
    });
  const completed = (await history.getEvaluatedCommand({ serviceIndex: 2 }))
    .result;
  const finalized = (await source.getServiceCommand({ serviceIndex: 2 }))
    .result;
  if (
    completed._tag !== 'Success' ||
    completed.success === null ||
    finalized._tag !== 'Success' ||
    finalized.success === null
  ) {
    expect.fail('Expected the retained external command');
  }
  expect(completed.success.payload).toBe(observation.success.payload);
  expect(completed.success.outcome).toEqual(finalized.success.outcome);
  expect(completed.success.outcome).toMatchObject({
    result: { _tag: 'Success', success: 'Success' },
    finalizedAt: expect.any(Date),
  });
  expect(await getHead(repo)).toMatchObject([{ serviceIndex: 2 }]);
  expect(await getResources(repo)).toEqual(originalState.resources);
  expect(
    (await source.admitFromServiceNode({ commands: [original] })).result,
  ).toMatchObject({
    _tag: 'Success',
    success: [{ id: original.id, pushIndex: 1 }],
  });
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  expect(
    await runInDurableObject(source, ({ db, schema }) => ({
      admittedThrough: db.select().from(schema.admissionPosition).get()
        ?.lastIndex,
      pending: db.select().from(schema.externalOperationOutbox).all(),
    })),
  ).toEqual({ admittedThrough: 2, pending: [] });
  expect(await getReservationWorkRequests()).toHaveLength(
    requestsAfterObservation,
  );
}, 30_000);

it('admits a successful ordinary continuation for a recorded provider failure', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const repo = await getRepo();
  const history = await getHistory();
  const original = authoredReservationWork(
    'node_authored_failure',
    'rsv_authored_failure',
  );
  await olderControls().refuseReservationWork('rsv_authored_failure');
  await runInDurableObject(source, async (instance, state) => {
    const observed = createExecutionContext();
    const native = state.waitUntil;
    state.waitUntil = promise => {
      observed.waitUntil(promise);
      native.call(state, promise);
    };
    try {
      expect(
        (await instance.admitFromServiceNode({ commands: [original] })).result
          ._tag,
      ).toBe('Success');
      expect((await instance.executeCommandsThrough(1)).result._tag).toBe(
        'Success',
      );
      await instance.onAlarm();
      await waitOnExecutionContext(observed);
    } finally {
      state.waitUntil = native;
    }
  });
  const parent = (await history.getEvaluatedCommand({ serviceIndex: 1 }))
    .result;
  if (parent._tag !== 'Success' || parent.success === null) {
    expect.fail('Expected authored output');
  }
  const external = parent.success.operations[1];
  if (external?.operationName !== 'external') {
    expect.fail('Expected an authored external operation');
  }
  const externalCommand = (await source.getServiceCommand({ serviceIndex: 2 }))
    .result;
  if (externalCommand._tag !== 'Success' || externalCommand.success === null) {
    expect.fail('Expected the admitted provider Failure');
  }
  expect(externalCommand).toMatchObject({
    _tag: 'Success',
    success: {
      id: external.externalCommandId,
      commandName: 'recordReservationObservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: 'rsv_authored_failure',
        observation: 'Failure',
      }),
      serviceName: 'reservations',
      serviceVersion: 1,
      kind: 'system',
    },
  });
  const requestCount = (await getReservationWorkRequests()).length;
  expect(requestCount).toBeGreaterThan(0);
  expect((await source.executeCommandsThrough(2)).result._tag).toBe('Success');
  await expect
    .poll(
      async () =>
        (await history.getEvaluatedCommand({ serviceIndex: 2 })).result,
    )
    .toMatchObject({
      _tag: 'Success',
      success: {
        id: external.externalCommandId,
        outcome: { result: { _tag: 'Success', success: 'Failure' } },
        operations: [],
      },
    });
  const completed = (await history.getEvaluatedCommand({ serviceIndex: 2 }))
    .result;
  const finalized = (await source.getServiceCommand({ serviceIndex: 2 }))
    .result;
  if (
    completed._tag !== 'Success' ||
    completed.success === null ||
    finalized._tag !== 'Success' ||
    finalized.success === null
  ) {
    expect.fail('Expected the retained failure-handling external command');
  }
  expect(completed.success.payload).toBe(externalCommand.success.payload);
  expect(completed.success.outcome).toEqual(finalized.success.outcome);
  expect(completed.success.outcome).toMatchObject({
    result: { _tag: 'Success', success: 'Failure' },
    finalizedAt: expect.any(Date),
  });
  expect(await getMaterialization(repo)).toMatchObject({
    resources: [{ id: 'rsv_authored_failure', expiresAt: 60_001 }],
    head: [{ serviceIndex: 2 }],
  });
  expect(
    await runInDurableObject(source, ({ db, schema }) =>
      db.select().from(schema.externalOperationOutbox).all(),
    ),
  ).toEqual([]);
  expect(await getReservationWorkRequests()).toHaveLength(requestCount);
}, 20_000);

test.skipIf(env.PINNED_OLDER_SERVICE_REPO === undefined)(
  'replays source-validated continuations across independently pinned Service releases',
  async () => {
    const source = env.SERVICE_CHAIN.getByName(
      `sc_${getInstanceSystemId()}/reservations`,
    );
    const older = env.PINNED_OLDER_SERVICE_REPO.getByName(
      `svr_${getInstanceSystemId()}/reservations/1`,
    );
    const newer = env.PINNED_NEWER_SERVICE_REPO.getByName(
      `svr_${getInstanceSystemId()}/reservations/2`,
    );
    const olderHistory = env.PINNED_OLDER_SERVICE_VERSION_CHAIN.getByName(
      `svc_${getInstanceSystemId()}/reservations/1`,
    );
    const newerHistory = env.PINNED_NEWER_SERVICE_VERSION_CHAIN.getByName(
      `svc_${getInstanceSystemId()}/reservations/2`,
    );
    const admitReservation = (reservationId: string, expiresAt: number) =>
      source.admitDirectSystemCommand({
        command: {
          commandName: 'createReservation',
          contractVersion: 1,
          serviceName: 'reservations',
          serviceVersion: 2,
          kind: 'system',
          payload: JSON.stringify({ reservationId, expiresAt }),
        },
      });

    expect(
      Object.keys(pinnedOlderConfig().system.services.reservations.releases),
    ).toEqual(['1']);
    await env.PINNED_PROVIDER.put('replay-source-unavailable', '');
    expect(
      (await admitReservation('rsv_pinned_original', 1)).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { serviceIndex: 1, serviceVersion: 2 },
    });
    expect(
      (await newer.awaitEvaluatedCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { serviceVersion: 2, operations: [expect.any(Object)] },
    });

    expect(
      (await older.awaitEvaluatedCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-replay-adapter-source-failed' },
    });
    expect((await olderHistory.getInputCheckpoint()).result).toMatchObject({
      _tag: 'Success',
      success: { serviceIndex: 0 },
    });
    await env.PINNED_PROVIDER.delete('replay-source-unavailable');
    expect(
      (await older.awaitEvaluatedCommand({ serviceIndex: 1 })).result._tag,
    ).toBe('Success');

    for (const [
      serviceIndex,
      reservationId,
      mode,
      commandName,
      contractVersion,
    ] of [
      [2, 'rsv_pinned_adapted', 'success', 'completeReservationProbe', 2],
      [3, 'rsv_pinned_unsupported', 'failure', 'recordPinnedProbe', 1],
      [4, 'rsv_pinned_mapping_failure', 'failure', 'recordPinnedProbe', 1],
    ] as const) {
      const id = `cmd_${reservationId}` as const;
      await runInDurableObject(source, ({ db, schema }) => {
        db.insert(schema.externalOperationOutbox)
          .values({
            externalCommandId: id,
            externalContractName: 'probeReservationWork',
            externalContractVersion: 2,
            serviceVersion: 2,
            timeoutMs: 500,
            parentServiceIndex: 1,
            payload: JSON.stringify({ reservationId, mode, finalizer: false }),
          })
          .run();
      });
      await runInDurableObject(source, instance => instance.onAlarm());
      await expect
        .poll(
          async () =>
            (await newerHistory.getEvaluatedCommand({ serviceIndex })).result,
        )
        .toMatchObject({
          _tag: 'Success',
          success: {
            id,
            commandName,
            contractVersion,
            serviceVersion: 2,
            payload: serviceIndex === 4 ? null : expect.any(String),
            outcome: {
              result: { _tag: serviceIndex === 4 ? 'Failure' : 'Success' },
            },
          },
        });
    }

    const readProviderCalls = async () =>
      (await env.PINNED_PROVIDER.list({ prefix: 'provider/' })).objects.map(
        item => item.key,
      );
    const providerCalls = await readProviderCalls();
    const mapperCalls = () =>
      env.PINNED_PROVIDER.list({ prefix: 'owner-reply/' });
    const committedMappers = (await mapperCalls()).objects;
    expect(providerCalls).toEqual([
      expect.stringMatching(/^provider\/rsv_pinned_adapted\/2\//),
      expect.stringMatching(/^provider\/rsv_pinned_mapping_failure\/2\//),
      expect.stringMatching(/^provider\/rsv_pinned_unsupported\/2\//),
    ]);
    expect(committedMappers).toHaveLength(3);

    for (const [serviceIndex, commandName] of [
      [5, 'recordFailedProbe'],
      [6, 'failingProbe'],
    ] as const) {
      expect(
        (
          await source.admitDirectSystemCommand({
            command: {
              commandName,
              contractVersion: 2,
              serviceName: 'reservations',
              serviceVersion: 2,
              kind: 'system',
              payload: '{}',
            },
          })
        ).result,
      ).toMatchObject({ _tag: 'Success', success: { serviceIndex } });
      expect(
        (await newer.awaitEvaluatedCommand({ serviceIndex })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: { outcome: { result: { _tag: 'Success' } } },
      });
      await expect
        .poll(
          async () =>
            (await olderHistory.getEvaluatedCommand({ serviceIndex })).result,
        )
        .toMatchObject({
          _tag: 'Success',
          success: {
            commandName,
            contractVersion: 2,
            payload: '{}',
            operations: [],
            outcome: {
              result: {
                _tag: 'Failure',
                failure: { code: 'service-contract-unsupported' },
              },
            },
          },
        });
    }

    expect((await admitReservation('rsv_pinned_next', 5)).result).toMatchObject(
      {
        _tag: 'Success',
        success: { serviceIndex: 7, serviceVersion: 2 },
      },
    );
    for (const [repo, history] of [
      [older, olderHistory],
      [newer, newerHistory],
    ] as const) {
      await expect
        .poll(async () => (await history.getInputCheckpoint()).result)
        .toMatchObject({ _tag: 'Success', success: { serviceIndex: 7 } });
      expect(
        await repo.getRepoTableRows({ tableName: 'materializationHead' }),
      ).toMatchObject({
        result: { _tag: 'Success', success: { rows: [{ serviceIndex: 7 }] } },
      });
      expect(
        await repo.getRepoTableRows({
          tableName: getTableName(reservationV1.drizzleSchema),
        }),
      ).toMatchObject({
        result: {
          _tag: 'Success',
          success: {
            rows: [
              expect.objectContaining({
                id: 'rsv_pinned_original',
                expiresAt: 1,
              }),
              expect.objectContaining({ id: 'rsv_pinned_next', expiresAt: 5 }),
            ],
          },
        },
      });
    }
    expect(
      (await olderHistory.getEvaluatedCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        id: 'cmd_rsv_pinned_adapted',
        outcome: { result: { _tag: 'Success' } },
      },
    });
    expect(
      (await olderHistory.getEvaluatedCommand({ serviceIndex: 3 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        id: 'cmd_rsv_pinned_unsupported',
        operations: [],
        outcome: {
          result: {
            _tag: 'Failure',
            failure: { code: 'service-contract-unsupported' },
          },
        },
      },
    });
    const failure = (
      await newerHistory.getEvaluatedCommand({ serviceIndex: 4 })
    ).result;
    if (failure._tag !== 'Success' || failure.success === null) {
      expect.fail('Pinned source did not publish the construction failure');
    }
    expect(
      (await olderHistory.getEvaluatedCommand({ serviceIndex: 4 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        id: 'cmd_rsv_pinned_mapping_failure',
        payload: null,
        operations: [],
        outcome: {
          finalizedAt: failure.success.outcome.finalizedAt,
          result: {
            _tag: 'Failure',
            failure: { code: 'encode-command-payload-failed' },
          },
        },
      },
    });
    expect(await readProviderCalls()).toEqual(providerCalls);
    expect((await mapperCalls()).objects.map(item => item.key)).toEqual(
      committedMappers.map(item => item.key),
    );
  },
  20_000,
);
