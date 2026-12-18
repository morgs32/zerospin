import {
  ExternalOperationPositionSchema,
  ServiceNodePushSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { newWebSocketRpcSession } from 'capnweb';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { eq, getTableName, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';

import {
  getServiceVersionArchive,
  getServiceVersionChain,
} from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import type { IServiceVersionRepo } from '../../src/ServiceVersionRepo/types.ts';
import type { IChainWorkStep } from '../../src/SystemRepo/releaseUse/makeChainReleaseWork.ts';
import { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { isWorkerdProject, testIn } from '../workerdProject.ts';

import type {
  ExternalDeliveryControls,
  ExternalDeliveryRepo,
} from './externalDeliveryTestWorkers.ts';
import { pinnedOlderConfig, system } from './system.ts';

const it = testIn('service-external-delivery');
const testDisconnect = testIn('service-external-delivery-disconnect');
const testPinnedReleases = testIn('service-external-delivery-pinned');
const describeInvocation = isWorkerdProject('service-external-delivery-pinned')
  ? undefined
  : describe;

const operationPosition = Schema.decodeUnknownSync(
  ExternalOperationPositionSchema,
);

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

const release = { serviceName: 'reservations', serviceVersion: 1 };
const chainName = `sc_${fixture.systemId}/reservations`;
const reconcile = async () =>
  Effect.runPromise(
    readRpcEnvelope(
      await env.SYSTEM_REPO.getByName('system').reconcileReleaseUse(release),
    ),
  );

async function expectChainWork(step: IChainWorkStep, registrationId?: string) {
  const blockers = await reconcile();
  expect(blockers).toMatchObject([
    {
      repoType: 'ServiceChain',
      repoName: chainName,
      durableObjectId: env.SERVICE_CHAIN.idFromName(chainName).toString(),
      release,
      status: 'active',
      registrationId: registrationId ?? expect.any(String),
      work: expect.arrayContaining([expect.objectContaining(step)]),
    },
  ]);
  const [blocker] = blockers;
  if (!blocker) expect.fail('Expected the registered ServiceChain');
  return blocker.registrationId;
}

const olderControls = () => env.EXTERNAL_DELIVERY_V1_CONTROL;
const newerControls = () => env.EXTERNAL_DELIVERY_V2_CONTROL;
const resetControls = () =>
  Promise.all([
    olderControls()?.resetExternalDelivery(),
    newerControls()?.resetExternalDelivery(),
  ]);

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
  for (const serviceVersion of [1, 2]) {
    const key = { ...fixture, serviceVersion };
    const [history, archive] = await Promise.all([
      Effect.runPromise(getServiceVersionChain({ key })),
      Effect.runPromise(
        getServiceVersionArchive({ key: { ...key, firstServiceIndex: 1 } }),
      ),
    ]);
    for (const store of [history, archive]) {
      expect(
        (await store.getEvaluatedCommand({ serviceIndex: 1 })).result,
      ).toEqual({
        _tag: 'Success',
        success: null,
      });
    }
  }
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

describeInvocation?.('Service version repo invocation', () => {
  const window = { timeout: 5_000 };

  const source = () =>
    env.SERVICE_CHAIN.getByName(`sc_${getInstanceSystemId()}/reservations`);

  it('keeps an interrupted grant until ServiceChain confirms admission never committed', async () => {
    const register = SystemRepo.prototype.registerReleaseUse;
    const releaseGrant = Promise.withResolvers<void>();
    let granted = false;
    using _registration = vi
      .spyOn(SystemRepo.prototype, 'registerReleaseUse')
      .mockImplementationOnce(async function (this: SystemRepo, registration) {
        const reply = await register.call(this, registration);
        if (reply.result._tag === 'Success') {
          granted = true;
          await releaseGrant.promise;
        }
        return reply;
      });
    const caller = runInDurableObject(source(), chain =>
      chain.admitDirectSystemCommand({
        command: {
          kind: 'system',
          ...release,
          commandName: 'createReservation',
          contractVersion: 1,
          payload: JSON.stringify({
            reservationId: 'rsv_interrupt',
            expiresAt: 1,
          }),
        },
      }),
    );
    const interrupted = Promise.allSettled([caller]);
    try {
      await expect.poll(() => granted, window).toBe(true);
      await expectChainWork({ step: 'admission-in-progress' });
      expect(
        (await source().getServiceCommand({ serviceIndex: 1 })).result,
      ).toEqual({
        _tag: 'Success',
        success: null,
      });
      await expect(
        runInDurableObject(source(), (_, state) =>
          state.abort('Interrupted Service admission'),
        ),
      ).rejects.toThrow();
    } finally {
      releaseGrant.resolve();
    }
    expect(await interrupted).toMatchObject([{ status: 'rejected' }]);
    const inspect = vi.spyOn(ServiceChain.prototype, 'inspectReleaseWork');
    expect(await reconcile()).toEqual([]);
    expect(inspect).toHaveBeenCalledOnce();
    expect(await reconcile()).toEqual([]);
    expect(inspect).toHaveBeenCalledOnce();
    expect(
      (await source().getServiceCommand({ serviceIndex: 1 })).result,
    ).toEqual({
      _tag: 'Success',
      success: null,
    });
  });

  it('preserves a fresh ServiceChain grant when an older idle inspection replies', async () => {
    const chain = source();
    const completed = await chain.executeDirectSystemCommand({
      command: {
        kind: 'system',
        ...release,
        commandName: 'createReservation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId: 'rsv_initial', expiresAt: 1 }),
      },
    });
    expect(completed.result).toMatchObject({
      success: { result: { _tag: 'Success' } },
    });

    const sendReply = Promise.withResolvers<void>();
    const inspect = ServiceChain.prototype.inspectReleaseWork;
    let idleRegistrationId: string | undefined;
    using _inspection = vi
      .spyOn(ServiceChain.prototype, 'inspectReleaseWork')
      .mockImplementationOnce(
        async function (this: ServiceChain, version, registrationId) {
          const reply = await inspect.call(this, version, registrationId);
          if (
            reply.result._tag === 'Success' &&
            reply.result.success.work.length === 0
          ) {
            idleRegistrationId = registrationId;
            await sendReply.promise;
          }
          return reply;
        },
      );
    const control = getRepoControl();
    await control.holdEnqueue(1);
    const cleanup = reconcile();
    try {
      await expect
        .poll(() => idleRegistrationId, window)
        .toEqual(expect.any(String));
      using registrations = vi.spyOn(
        SystemRepo.prototype,
        'registerReleaseUse',
      );
      const admitted = await chain.admitDirectSystemCommand({
        command: {
          kind: 'system',
          ...release,
          commandName: 'performReservationWork',
          contractVersion: 1,
          payload: JSON.stringify({
            reservationId: 'rsv_fresh',
            mode: 'noop',
            expiresAt: 1,
          }),
        },
      });
      expect(admitted.result).toMatchObject({ success: { serviceIndex: 2 } });
      expect(registrations).toHaveBeenCalledOnce();
      const fresh = registrations.mock.calls[0]![0];
      expect(fresh.registrationId).not.toBe(idleRegistrationId);

      const assignment = () =>
        runInDurableObject(chain, ({ db, schema }) =>
          db.select().from(schema.externalOperationOutbox).get(),
        );
      await expect
        .poll(assignment, window)
        .toMatchObject({ parentServiceIndex: 2, enqueueIndex: 1 });
      const row = await assignment();
      if (!row) expect.fail('Expected the fresh unacknowledged assignment');
      sendReply.resolve();
      await cleanup;
      await expectChainWork(
        {
          step: 'assignment-awaiting-enqueue-acknowledgement',
          ...operationPosition(row),
          enqueueIndex: 1,
          serviceIndex: 2,
        },
        fresh.registrationId,
      );
    } finally {
      sendReply.resolve();
      await Promise.all([cleanup, control.holdEnqueue(null)]);
    }
    await expect.poll(reconcile, window).toEqual([]);
    // Let both releases finish replay before the fixture removes their history.
    await runInDurableObject(chain, instance =>
      Effect.runPromise(instance.replayCommandsFanout.drain()),
    );
  });

  it('covers the admitted continuation and the next v1 assignment with the same registration', async () => {
    const repo = await getRepo();
    const control = getRepoControl();
    await control.holdEnqueue(1);
    await runInDurableObject(source(), ({ db }) => {
      db.run(
        sql`CREATE TRIGGER hold_child_outcome BEFORE UPDATE OF outcome ON commands WHEN OLD.serviceIndex = 2 BEGIN SELECT RAISE(ABORT, 'hold-child-outcome'); END`,
      );
    });
    const assignment = (index: number) =>
      runInDurableObject(source(), ({ db, schema }) =>
        db
          .select()
          .from(schema.externalOperationOutbox)
          .where(eq(schema.externalOperationOutbox.enqueueIndex, index))
          .get(),
      );
    try {
      expect(
        (
          await source().admitDirectSystemCommand({
            command: {
              kind: 'system',
              ...release,
              commandName: 'performReservationWork',
              contractVersion: 1,
              payload: JSON.stringify({
                reservationId: 'rsv_foreground',
                mode: 'success',
                expiresAt: 1,
              }),
            },
          })
        ).result._tag,
      ).toBe('Success');
      await expect
        .poll(() => assignment(1), window)
        .toMatchObject({ parentServiceIndex: 1 });
      const first = await assignment(1);
      if (!first) expect.fail('Expected the first v1 assignment');
      expect(await getRepoRows(repo, 'externalInvocations')).toEqual([]);
      const registration = await expectChainWork({
        step: 'assignment-awaiting-enqueue-acknowledgement',
        ...operationPosition(first),
        enqueueIndex: 1,
      });
      // Let the first assignment reach the executor. Its child cannot finalize yet.
      await control.holdEnqueue(2);
      await expect
        .poll(
          async () =>
            (await source().getServiceCommand({ serviceIndex: 2 })).result,
          window,
        )
        .toMatchObject({
          success: { externalOrigin: operationPosition(first), outcome: null },
        });
      await expect
        .poll(() => getRepoRows(repo, 'externalInvocations'), window)
        .toEqual([]);
      await expectChainWork(
        {
          step: 'command-awaiting-outcome',
          commandId: expect.stringMatching(/^cmd_reservations_/),
          serviceIndex: 2,
        },
        registration,
      );
      await runInDurableObject(source(), ({ db }) => {
        db.run(sql`DROP TRIGGER hold_child_outcome`);
      });
      await expect
        .poll(() => assignment(2), window)
        .toMatchObject({ parentServiceIndex: 2 });
      const second = await assignment(2);
      if (!second) expect.fail('Expected the continuation’s v1 assignment');
      await expectChainWork(
        {
          step: 'assignment-awaiting-enqueue-acknowledgement',
          ...operationPosition(second),
          enqueueIndex: 2,
        },
        registration,
      );
    } finally {
      await control.holdEnqueue(null);
      await runInDurableObject(source(), ({ db }) => {
        db.run(sql`DROP TRIGGER IF EXISTS hold_child_outcome`);
      });
    }
    await expect
      .poll(
        async () =>
          (await source().getServiceCommand({ serviceIndex: 3 })).result,
        window,
      )
      .toMatchObject({
        success: {
          outcome: {
            result: {
              _tag: 'Failure',
              failure: { code: 'fixture-continuation-failed' },
            },
          },
        },
      });
    await expect.poll(reconcile, window).toEqual([]);
  });

  testDisconnect(
    'admits the Users@1 username for 43 before the held lookup for 42 after a disconnect and ServiceChain restart',
    async () => {
      const repo = await getRepo();
      const control = getRepoControl();
      const users = env.SERVICE_CHAIN.getByName(`sc_${fixture.systemId}/users`);
      const heldUsernameReplies = async () => {
        const { objects } = await env.PINNED_PROVIDER.list({
          prefix: 'held-findUsername/usr_42/',
          include: ['customMetadata'],
        });
        return objects.map(({ key, customMetadata }) => ({
          key,
          username: customMetadata?.username,
        }));
      };
      for (const payload of [
        { userId: 'usr_42', aggregateId: 'rsv_42', username: 'juniper' },
        { userId: 'usr_43', aggregateId: 'rsv_43', username: 'rowan' },
      ]) {
        expect(
          (
            await users.executeDirectSystemCommand({
              command: {
                kind: 'system',
                serviceName: 'users',
                serviceVersion: 1,
                commandName: 'createUser',
                contractVersion: 1,
                payload: JSON.stringify(payload),
              },
            })
          ).result,
        ).toMatchObject({ success: { result: { _tag: 'Success' } } });
      }
      const response = await SELF.fetch('https://instance.test', {
        headers: { Upgrade: 'websocket' },
      });
      const socket = response.webSocket;
      if (!socket) throw new Error('Expected the administrative RPC WebSocket');
      socket.accept();
      let assignment: Parameters<IServiceVersionRepo['enqueueInvocation']>[0];
      let heldReplies: Awaited<ReturnType<typeof heldUsernameReplies>>;
      try {
        using gateway = newWebSocketRpcSession<ISystemGatewayRpc>(socket);
        using api = await gateway.getSystemApi({ zerospinSecretKey: 'sk_dev' });
        await control.setLostEnqueueReplyIndex(1);
        const call = Promise.allSettled([
          api.executeServiceCommand({
            traceContext: null,
            args: [
              {
                command: {
                  kind: 'system',
                  serviceName: 'reservations',
                  serviceVersion: 1,
                  commandName: 'requestReservationUsername',
                  contractVersion: 1,
                  payload: JSON.stringify({
                    reservationId: 'rsv_42',
                    userId: 'usr_42',
                  }),
                },
              },
            ],
          }),
        ]);
        try {
          heldReplies = await vi.waitFor(async () => {
            const replies = await heldUsernameReplies();
            expect(replies).toMatchObject([{ username: 'juniper' }]);
            return replies;
          }, window);
          const pending = await runInDurableObject(source(), ({ db, schema }) =>
            db.select().from(schema.externalOperationOutbox).get(),
          );
          if (!pending) {
            throw new Error('Expected the unacknowledged assignment');
          }
          assignment = {
            ...operationPosition(pending),
            enqueueIndex: pending.enqueueIndex,
            parentServiceIndex: pending.parentServiceIndex,
            externalContractName: pending.externalContractName,
            externalContractVersion: pending.externalContractVersion,
            payload: Schema.decodeSync(Schema.fromJsonString(Schema.Json))(
              pending.payload,
            ),
          };
          expect(assignment).toMatchObject({
            parentServiceIndex: 1,
            enqueueIndex: 1,
            externalContractName: 'probeReservationWork',
            externalContractVersion: 1,
            payload: {
              reservationId: 'rsv_42',
              userId: 'usr_42',
              mode: 'success',
            },
          });
          await expect
            .poll(() => control.getEnqueueDeliveries(), window)
            .toContainEqual({
              assignment,
              result: {
                _tag: 'Success',
                success: { acknowledgedEnqueueIndex: 1 },
              },
            });
          await expect
            .poll(
              () => control.getInspectionCount(operationPosition(pending)),
              window,
            )
            .toBeGreaterThan(1);
          expect(
            (await repo.enqueueInvocation({ ...assignment, enqueueIndex: 3 }))
              .result,
          ).toMatchObject({
            failure: { code: 'external-invocation-enqueue-gap' },
          });
        } finally {
          socket.close(1000, 'caller disconnected');
          expect(await call).toMatchObject([
            { status: 'rejected', reason: expect.any(Error) },
          ]);
        }
        // Allow an inspection in flight at close to finish, then span several waiter polls.
        await scheduler.wait(200);
        const afterDisconnect = await control.getInspectionCount(
          operationPosition(assignment),
        );
        await scheduler.wait(600);
        expect(
          await control.getInspectionCount(operationPosition(assignment)),
        ).toBe(afterDisconnect);
        expect(await heldUsernameReplies()).toEqual(heldReplies);
        await evictDurableObject(source());
        const attemptsBeforeRecovery = (await control.getEnqueueDeliveries())
          .length;
        await control.setLostEnqueueReplyIndex(null);
        expect(
          (
            await source().executeDirectSystemCommand({
              command: {
                kind: 'system',
                serviceName: 'reservations',
                serviceVersion: 1,
                commandName: 'requestReservationUsername',
                contractVersion: 1,
                payload: JSON.stringify({
                  reservationId: 'rsv_43',
                  userId: 'usr_43',
                }),
              },
            })
          ).result,
        ).toMatchObject({ success: { result: { _tag: 'Success' } } });
        const recovered = (await control.getEnqueueDeliveries()).slice(
          attemptsBeforeRecovery,
        );
        expect(recovered[0]).toEqual({
          assignment,
          result: { _tag: 'Success', success: { acknowledgedEnqueueIndex: 1 } },
        });
        const indexes = recovered.map(
          ({ assignment }) => assignment.enqueueIndex,
        );
        expect(indexes.indexOf(2)).toBeGreaterThan(indexes.lastIndexOf(1));
        const next = recovered.find(
          ({ assignment }) => assignment.enqueueIndex === 2,
        );
        if (!next) expect.fail('Expected the second lookup assignment');
        expect(next.assignment).toMatchObject({
          parentServiceIndex: 2,
          payload: { reservationId: 'rsv_43', userId: 'usr_43' },
        });
        expect(
          (await source().getServiceCommand({ serviceIndex: 3 })).result,
        ).toMatchObject({
          success: {
            ...release,
            serviceIndex: 3,
            externalOrigin: operationPosition(next.assignment),
            commandName: 'completeReservationProbe',
            payload: JSON.stringify({
              reservationId: 'rsv_43',
              observation: 'rowan',
            }),
            outcome: { result: { _tag: 'Success' } },
          },
        });
        await scheduler.wait(45_000);
        await control.runInvocationAlarm();
        expect(
          (await env.SYSTEM_REPO.getByName('system').retireRelease(release))
            .result,
        ).toMatchObject({
          success: {
            status: 'blocked',
            release,
            blockers: expect.arrayContaining([
              expect.objectContaining({
                repoType: 'ServiceChain',
                repoName: chainName,
                work: expect.arrayContaining([
                  expect.objectContaining({
                    step: 'running',
                    enqueueIndex: 1,
                    ...operationPosition(assignment),
                  }),
                ]),
              }),
            ]),
          },
        });
        expect(await heldUsernameReplies()).toEqual(heldReplies);
        expect(
          (await source().getServiceCommand({ serviceIndex: 4 })).result,
        ).toEqual({ _tag: 'Success', success: null });
      } finally {
        if (socket.readyState === WebSocket.OPEN) socket.close();
        await Promise.all([
          control.setLostEnqueueReplyIndex(null),
          env.PINNED_PROVIDER.put('release/findUsername/usr_42', 'ready'),
        ]);
      }
      await expect
        .poll(
          async () =>
            (await source().getServiceCommand({ serviceIndex: 4 })).result,
          window,
        )
        .toMatchObject({
          success: {
            ...release,
            serviceIndex: 4,
            externalOrigin: operationPosition(assignment),
            commandName: 'completeReservationProbe',
            payload: JSON.stringify({
              reservationId: 'rsv_42',
              observation: 'juniper',
            }),
            outcome: { result: { _tag: 'Success' } },
          },
        });
      await expect
        .poll(() => getRepoRows(repo, 'externalInvocations'), window)
        .toEqual([]);
      expect((await repo.enqueueInvocation(assignment)).result).toEqual({
        _tag: 'Success',
        success: { acknowledgedEnqueueIndex: 2 },
      });
      expect(await olderControls().getProbeAttempts()).toHaveLength(2);
      expect(await heldUsernameReplies()).toEqual([]);
      expect(
        (await env.PINNED_PROVIDER.list({ prefix: 'provider/rsv_42/1/' }))
          .objects,
      ).toHaveLength(1);
    },
    80_000,
  );

  it('admits the callback before its enqueue reply and cools down only the failed release', async () => {
    const control = getRepoControl();
    await control.setLostEnqueueReplyIndex(1);
    // Keep the other release's RPCs inside the first release's cooldown even on a slow runner.
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
    try {
      expect(
        (
          await source().admitDirectSystemCommand({
            command: {
              kind: 'system',
              serviceName: 'reservations',
              serviceVersion: 1,
              commandName: 'performReservationWork',
              contractVersion: 1,
              payload: JSON.stringify({
                reservationId: 'rsv_before_ack',
                mode: 'noop',
                expiresAt: 1,
              }),
            },
          })
        ).result._tag,
      ).toBe('Success');
      const assignment = () =>
        runInDurableObject(source(), ({ db, schema }) =>
          db.select().from(schema.externalOperationOutbox).get(),
        );
      await expect.poll(assignment, window).toMatchObject({
        parentServiceIndex: 1,
        enqueueIndex: 1,
        serviceVersion: 1,
      });
      const pending = await assignment();
      if (!pending) expect.fail('Expected the unacknowledged v1 assignment');
      await expect
        .poll(
          async () =>
            (await source().getServiceCommand({ serviceIndex: 2 })).result,
          window,
        )
        .toMatchObject({
          success: {
            externalOrigin: operationPosition(pending),
            serviceVersion: 1,
            commandName: 'completeReservationProbe',
            payload: JSON.stringify({
              reservationId: 'rsv_before_ack',
              observation: 'external-request-failed',
            }),
          },
        });
      expect(
        (
          await source().admitDirectSystemCommand({
            command: {
              kind: 'system',
              serviceName: 'reservations',
              serviceVersion: 1,
              commandName: 'performReservationWork',
              contractVersion: 1,
              payload: JSON.stringify({
                reservationId: 'rsv_next',
                mode: 'noop',
                expiresAt: 1,
              }),
            },
          })
        ).result._tag,
      ).toBe('Success');
      const { result } = await source().executeDirectSystemCommand({
        command: {
          kind: 'system',
          serviceName: 'reservations',
          serviceVersion: 2,
          commandName: 'performReservationWork',
          contractVersion: 1,
          payload: JSON.stringify({
            reservationId: 'rsv_newer',
            mode: 'success',
            expiresAt: 1,
          }),
        },
      });
      expect(result).toMatchObject({
        success: { result: { _tag: 'Success' } },
      });
      await expect
        .poll(
          () =>
            runInDurableObject(source(), ({ db, schema }) =>
              db
                .select()
                .from(schema.externalInvocationProgress)
                .orderBy(schema.externalInvocationProgress.serviceVersion)
                .all(),
            ),
          window,
        )
        .toMatchObject([
          {
            serviceVersion: 1,
            lastEnqueueIndex: 2,
            acknowledgedEnqueueIndex: 0,
          },
          {
            serviceVersion: 2,
            lastEnqueueIndex: 1,
            acknowledgedEnqueueIndex: 1,
          },
        ]);
      clock.mockReturnValue(now + 100);
      await runDurableObjectAlarm(source());
      expect(await control.getEnqueueDeliveries()).toHaveLength(1);
    } finally {
      await control.setLostEnqueueReplyIndex(null);
      clock.mockRestore();
    }
    await expect
      .poll(
        () =>
          runInDurableObject(source(), ({ db, schema }) =>
            db.select().from(schema.externalOperationOutbox).all(),
          ),
        window,
      )
      .toEqual([]);
    expect(
      (await source().getServiceCommand({ serviceIndex: 7 })).result,
    ).toMatchObject({ success: null });
  }, 15_000);

  it('recovers the durable phase and resends the exact continuation after a lost acknowledgement', async () => {
    const repo = await getRepo();
    const control = getRepoControl();
    const payload = {
      reservationId: 'rsv_repeat_write',
      mode: 'success',
    };
    const rows = () => getRepoRows(repo, 'externalInvocations');
    const providerCalls = () => olderControls().getProbeAttempts();
    const activationId = await control.getActivationId();
    await control.setInvocationFault('claim');
    expect(
      (
        await source().admitDirectSystemCommand({
          command: {
            kind: 'system',
            serviceName: 'reservations',
            serviceVersion: 1,
            commandName: 'performReservationWork',
            contractVersion: 1,
            payload: JSON.stringify({
              reservationId: 'rsv_repeat_write',
              mode: 'noop',
              expiresAt: 1,
            }),
          },
        })
      ).result._tag,
    ).toBe('Success');
    await expect.poll(rows, window).toMatchObject([{ status: 'queued' }]);
    const [queued] = await rows();
    const write = operationPosition(queued);
    await expect
      .poll(rows, window)
      .toMatchObject([{ status: 'queued', ...operationPosition(write) }]);
    const invocation = {
      ...operationPosition(write),
      enqueueIndex: 1,
    };
    const registration = await expectChainWork({
      step: 'queued',
      ...invocation,
    });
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
    await expectChainWork({ step: 'running', ...invocation }, registration);
    expect(await control.readInvocationAlarm()).not.toBeNull();
    expect(await control.getActivationId()).toBe(activationId);
    expect(await olderControls().getProbePayloadBuilds()).toEqual([]);
    expect(await olderControls().getProbeFailurePayloadBuilds()).toEqual([]);
    await control.setInvocationFault('submission');
    await control.runInvocationAlarm();
    await expect
      .poll(rows, window)
      .toMatchObject([{ status: 'observed', submission: null }]);
    await expectChainWork({ step: 'observed', ...invocation }, registration);
    const calls = await providerCalls();
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) expect(call.payload).toEqual(payload);
    expect(
      await (
        await env.PINNED_PROVIDER.get('reservation/rsv_repeat_write')
      )?.json(),
    ).toEqual(payload);

    const admit = ServiceChain.prototype.admitExternalContinuation;
    let admissionFault: 'before' | 'after' | 'invalid-index' | null = 'before';
    using admissions = vi
      .spyOn(ServiceChain.prototype, 'admitExternalContinuation')
      .mockImplementation(async function (this: ServiceChain, submission) {
        if (admissionFault === 'before') throw new Error('Chain unavailable');
        const reply = await admit.call(this, submission);
        if (reply.result._tag === 'Success') {
          expect(reply.result.success.serviceIndex).toBe(2);
          if (admissionFault === 'after') {
            throw new Error('Lost admission reply');
          }
          if (admissionFault === 'invalid-index') {
            return {
              ...reply,
              result: {
                ...reply.result,
                success: { serviceIndex: submission.parentServiceIndex },
              },
            };
          }
        }
        return reply;
      });
    await control.setInvocationFault(null);
    await control.runInvocationAlarm();
    await expect
      .poll(() => control.readBackgroundErrors(), window)
      .toContainEqual(expect.stringContaining('Chain unavailable'));
    const stored = await rows();
    expect(stored).toMatchObject([{ status: 'submitting' }]);
    const { submission } = Schema.decodeUnknownSync(
      Schema.Struct({ submission: Schema.fromJsonString(Schema.Json) }),
    )(stored[0]);
    expect(submission).toMatchObject({
      ...write,
      parentServiceIndex: 1,
      command: {
        commandName: 'completeReservationProbe',
      },
      failure: null,
    });
    expect(
      (await source().getServiceCommand({ serviceIndex: 2 })).result,
    ).toEqual({ _tag: 'Success', success: null });
    const builds = await olderControls().getProbePayloadBuilds();
    await evictDurableObject(control);
    admissionFault = 'after';
    const recovered = getRepoControl();
    expect(await recovered.getActivationId()).not.toBe(activationId);
    await recovered.runInvocationAlarm();
    await expect
      .poll(() => recovered.readBackgroundErrors(), window)
      .toContainEqual(expect.stringContaining('Lost admission reply'));
    expect(await rows()).toEqual(stored);
    const admitted = (await source().getServiceCommand({ serviceIndex: 2 }))
      .result;
    expect(admitted).toMatchObject({
      success: {
        externalOrigin: write,
        payload: JSON.stringify({
          reservationId: 'rsv_repeat_write',
          observation: 'completed',
        }),
      },
    });
    await expect
      .poll(
        () =>
          runInDurableObject(
            source(),
            ({ db, schema }) =>
              db.select().from(schema.finalizedPosition).get()
                ?.compactedThroughIndex,
          ),
        window,
      )
      .toBe(2);
    await expectChainWork({ step: 'submitting', ...invocation }, registration);
    admissionFault = 'invalid-index';
    await recovered.runInvocationAlarm();
    await expect
      .poll(() => recovered.readBackgroundErrors(), window)
      .toContainEqual(
        expect.stringContaining(
          'Invalid external continuation acknowledgement: Expected a value greater than 1',
        ),
      );
    expect(await rows()).toEqual(stored);
    expect(await recovered.readInvocationAlarm()).not.toBeNull();
    admissionFault = null;
    await recovered.runInvocationAlarm();
    await expect.poll(rows, window).toEqual([]);
    expect(admissions.mock.calls.length).toBeGreaterThanOrEqual(4);
    for (const [delivered] of admissions.mock.calls) {
      expect(delivered).toEqual(submission);
    }
    expect(await rows()).toEqual([]);
    expect(await reconcile()).toEqual([]);
    expect(await providerCalls()).toEqual(calls);
    expect(await olderControls().getProbePayloadBuilds()).toEqual(builds);
    expect(
      (await source().getServiceCommand({ serviceIndex: 2 })).result,
    ).toMatchObject({ success: { externalOrigin: write } });
    expect(
      (await source().getServiceCommand({ serviceIndex: 3 })).result,
    ).toEqual({ _tag: 'Success', success: null });
  }, 15_000);

  it('returns a verified conflict with an unfinished sibling and preserves the parent outcome', async () => {
    const repo = await getRepo();
    const waiting = source().executeDirectSystemCommand({
      command: {
        kind: 'system',
        serviceName: 'reservations',
        serviceVersion: 1,
        commandName: 'performReservationWork',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_conflict',
          mode: 'noop',
          expiresAt: 1,
        }),
      },
    });
    try {
      await expect
        .poll(() => getRepoRows(repo, 'externalInvocations'), window)
        .toHaveLength(2);
      const work = await runInDurableObject(source(), ({ db, schema }) =>
        db
          .select()
          .from(schema.pendingExternalOperations)
          .orderBy(schema.pendingExternalOperations.enqueueIndex)
          .all(),
      );
      const conflict = work[1];
      if (!conflict) throw new Error('Expected the second pending assignment');
      const original = (await source().getServiceCommand({ serviceIndex: 1 }))
        .result;
      expect(original).toMatchObject({
        success: { outcome: { result: { _tag: 'Success' } } },
      });
      const competingCommand = {
        kind: 'system',
        ...release,
        commandName: 'completeReservationProbe',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_conflict',
          observation: 'different content',
        }),
      } as const;
      expect(
        (
          await source().admitExternalContinuation({
            ...operationPosition(conflict),
            parentServiceIndex: 7,
            failure: null,
            command: competingCommand,
          })
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'external-continuation-assignment-mismatch' },
      });
      expect(
        (
          await source().admitExternalContinuation({
            ...operationPosition(conflict),
            parentServiceIndex: 1,
            failure: null,
            command: competingCommand,
          })
        ).result,
      ).toEqual({ _tag: 'Success', success: { serviceIndex: 2 } });
      await env.PINNED_PROVIDER.put('release/rsv_conflict', 'ready');
      await expect(waiting).resolves.toMatchObject({
        result: {
          _tag: 'Failure',
          failure: {
            code: 'external-continuation-content-conflict',
            extra: {
              ...operationPosition(conflict),
              serviceIndex: 2,
            },
          },
        },
      });
      expect(
        (await source().getServiceCommand({ serviceIndex: 1 })).result,
      ).toEqual(original);
      await expect
        .poll(
          async () =>
            (await repo.inspectInvocation(operationPosition(conflict))).result,
          window,
        )
        .toMatchObject({
          success: {
            invocation: {
              status: 'conflict',
              submission: {
                parentServiceIndex: 1,
                command: {
                  ...competingCommand,
                  payload: JSON.stringify({
                    reservationId: 'rsv_conflict',
                    observation: 'completed',
                  }),
                },
                failure: null,
              },
              conflict: {
                code: 'external-continuation-content-conflict',
                extra: {
                  serviceName: 'reservations',
                  serviceVersion: 1,
                  serviceIndex: 2,
                  ...operationPosition(conflict),
                },
              },
            },
          },
        });
      expect(
        (await source().getServiceCommand({ serviceIndex: 3 })).result,
      ).toMatchObject({ success: null });
    } finally {
      await env.PINNED_PROVIDER.put('release/rsv_conflict', 'ready');
      await env.PINNED_PROVIDER.put('release/rsv_sibling', 'ready');
    }
    await expect
      .poll(
        async () =>
          (await source().getServiceCommand({ serviceIndex: 3 })).result,
        window,
      )
      .toMatchObject({
        success: {
          payload: JSON.stringify({
            reservationId: 'rsv_sibling',
            observation: 'completed',
          }),
          outcome: { result: { _tag: 'Success' } },
        },
      });
    const rows = () => getRepoRows(repo, 'externalInvocations');
    await expect
      .poll(rows, window)
      .toMatchObject([{ status: 'conflict', submission: expect.any(String) }]);
    const admission = (await source().getServiceCommand({ serviceIndex: 2 }))
      .result;
    if (admission._tag !== 'Success' || !admission.success) {
      expect.fail('Expected the original conflict position');
    }
    if (
      admission.success.kind !== 'system' ||
      !admission.success.externalOrigin
    ) {
      expect.fail('Expected the admitted child origin');
    }
    const { externalOrigin: position, serviceIndex } = admission.success;
    expect(
      (await env.SYSTEM_REPO.getByName('system').retireRelease(release)).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        status: 'blocked',
        release,
        blockers: [
          {
            status: 'active',
            release,
            repoType: 'ServiceChain',
            repoName: chainName,
            work: expect.arrayContaining([
              expect.objectContaining({
                step: 'conflict',
                ...position,
                enqueueIndex: 2,
                conflict: expect.objectContaining({
                  code: 'external-continuation-content-conflict',
                  extra: { ...release, ...position, serviceIndex },
                }),
              }),
            ]),
          },
        ],
      },
    });
    const retained = await rows();
    await getRepoControl().runInvocationAlarm();
    expect(await rows()).toEqual(retained);
    expect(await olderControls().getProbeAttempts()).toHaveLength(2);
  }, 15_000);
});

it('redelivers the original mapper failure from published history after reservations@1 retires', async () => {
  const chain = env.SERVICE_CHAIN.getByName(chainName);
  const parentCommand = {
    kind: 'system',
    ...release,
    commandName: 'performReservationWork',
    contractVersion: 1,
    payload: JSON.stringify({
      reservationId: 'rsv_mapper_failure',
      mode: 'noop',
      expiresAt: 1,
    }),
  } as const;
  // Keep the admitted child in the Chain suffix for the first comparison.
  await runInDurableObject(chain, ({ db }) => {
    db.run(
      sql`CREATE TRIGGER hold_child_outcome BEFORE UPDATE OF outcome ON commands WHEN OLD.serviceIndex = 2 BEGIN SELECT RAISE(ABORT, 'hold-child-outcome'); END`,
    );
  });
  const parent = (
    await chain.admitDirectSystemCommand({ command: parentCommand })
  ).result;
  if (parent._tag !== 'Success') {
    expect.fail('Expected the v1 parent admission');
  }
  const parentServiceIndex = parent.success.serviceIndex;
  expect(parentServiceIndex).toBe(1);
  const readChild = async () =>
    (await chain.getServiceCommand({ serviceIndex: 2 })).result;
  await expect.poll(readChild, { timeout: 5_000 }).toMatchObject({
    success: {
      ...release,
      commandName: 'completeReservationProbe',
      payload: null,
      payloadFailure: { code: 'external-continuation-payload-failed' },
      outcome: null,
    },
  });
  const child = await readChild();
  if (
    child._tag !== 'Success' ||
    child.success?.kind !== 'system' ||
    !child.success.payloadFailure
  ) {
    expect.fail(
      'Expected the admitted system child and its original payloadFailure',
    );
  }
  const {
    serviceIndex,
    outcome: _outcome,
    payloadFailure: failure,
    id: _id,
    externalOrigin: position,
    ...command
  } = child.success;
  if (!position) expect.fail('Expected the external child position');
  const submission = { ...position, parentServiceIndex, command, failure };
  for (const phase of ['retained', 'retired']) {
    if (phase === 'retired') {
      await runInDurableObject(chain, ({ db }) => {
        db.run(sql`DROP TRIGGER hold_child_outcome`);
      });
      await expect
        .poll(
          () =>
            runInDurableObject(
              chain,
              ({ db, schema }) =>
                db.select().from(schema.finalizedPosition).get()
                  ?.compactedThroughIndex,
            ),
          { timeout: 5_000 },
        )
        .toBe(serviceIndex);
      const archive = await Effect.runPromise(
        getServiceVersionArchive({ key: { ...fixture, firstServiceIndex: 1 } }),
      );
      await expect
        .poll(
          async () =>
            (await archive.getEvaluatedCommand({ serviceIndex })).result,
          { timeout: 5_000 },
        )
        .toMatchObject({
          success: {
            ...command,
            serviceIndex,
            payloadFailure: failure,
            outcome: { result: { _tag: 'Failure', failure } },
          },
        });
      const catalog = env.SYSTEM_REPO.getByName('system');
      await expect
        .poll(async () => (await catalog.retireRelease(release)).result, {
          timeout: 5_000,
        })
        .toEqual({
          _tag: 'Success',
          success: { status: 'retired', release },
        });
      expect(
        (await chain.admitDirectSystemCommand({ command: parentCommand }))
          .result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-retired' },
      });
    }
    expect((await chain.admitExternalContinuation(submission)).result).toEqual({
      _tag: 'Success',
      success: { serviceIndex },
    });
    for (const changed of [
      {
        ...submission,
        failure: { ...failure, message: 'Different mapper failure' },
      },
      { ...submission, command: { ...command, contractVersion: 2 } },
    ]) {
      expect(
        (await chain.admitExternalContinuation(changed)).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: {
          code: 'external-continuation-content-conflict',
          extra: { ...release, ...position, serviceIndex },
        },
      });
    }
  }
}, 15_000);

it('waits through published descendants and returns the parent outcome when the grandchild refuses', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const control = getRepoControl();
  await control.holdParentEvaluation(true);
  const foreground = source.executeDirectSystemCommand({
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
  try {
    await expect
      .poll(
        () =>
          runInDurableObject(
            source,
            ({ db, schema }) =>
              db.select().from(schema.finalizedPosition).get()
                ?.compactedThroughIndex,
          ),
        { timeout: 5_000 },
      )
      .toBe(3);
    expect(await control.getCompletedEvaluations()).toEqual([]);
  } finally {
    await control.holdParentEvaluation(false);
  }
  const outcome = await foreground;
  expect(await control.getCompletedEvaluations()).toEqual([1, 2, 3]);
  const parent = (await source.getServiceCommand({ serviceIndex: 1 })).result;
  if (parent._tag !== 'Success' || !parent.success) {
    expect.fail('Expected the published parent');
  }
  expect(outcome.result).toEqual({
    _tag: 'Success',
    success: parent.success.outcome,
  });
  expect(parent.success.outcome).toMatchObject({ result: { _tag: 'Success' } });
  expect(
    (await source.getServiceCommand({ serviceIndex: 3 })).result,
  ).toMatchObject({
    success: {
      commandName: 'rejectProbeObservation',
      payload: JSON.stringify({ reservationId: 'rsv_foreground_child' }),
      outcome: {
        result: {
          _tag: 'Failure',
          failure: { code: 'fixture-continuation-failed' },
        },
      },
    },
  });
});

it('admits a successful ordinary continuation for a recorded provider failure', async () => {
  const source = env.SERVICE_CHAIN.getByName(
    `sc_${getInstanceSystemId()}/reservations`,
  );
  const repo = await getRepo();
  const history = await getHistory();
  const original = Schema.decodeUnknownSync(ServiceNodePushSchema)({
    commandName: 'performReservationWork',
    contractVersion: 1,
    payload: JSON.stringify({
      reservationId: 'rsv_authored_failure',
      expiresAt: 60_000,
      mode: 'externalExtension',
    }),
    serviceName: 'reservations',
    serviceVersion: 1,
    kind: 'actor',
    actorName: 'operator',
    actorVersion: 1,
    claims: { userId: 'one', department: 'billing' },
    nodeId: 'node_authored_failure',
    sessionName: 'operator',
    pushIndex: 1,
  });
  await olderControls().refuseReservationWork('rsv_authored_failure');
  expect(
    (await source.admitFromServiceNode({ commands: [original] })).result._tag,
  ).toBe('Success');
  await expect
    .poll(
      async () => (await source.getServiceCommand({ serviceIndex: 2 })).result,
      { timeout: 5000 },
    )
    .toMatchObject({ success: { outcome: { result: { _tag: 'Success' } } } });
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
      externalOrigin: {
        parentCommandId: parent.success.id,
        operationIndex: external.operationIndex,
      },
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
        externalOrigin: {
          parentCommandId: parent.success.id,
          operationIndex: external.operationIndex,
        },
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
  await expect
    .poll(() =>
      runInDurableObject(source, ({ db, schema }) =>
        db.select().from(schema.externalOperationOutbox).all(),
      ),
    )
    .toEqual([]);
  expect(await getReservationWorkRequests()).toHaveLength(requestCount);
}, 20_000);

testPinnedReleases(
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
    expect(
      Object.keys(pinnedOlderConfig().system.services.reservations.releases),
    ).toEqual(['1']);
    await env.PINNED_PROVIDER.put('replay-source-unavailable', '');
    expect(
      (
        await source.admitDirectSystemCommand({
          command: {
            commandName: 'createReservation',
            contractVersion: 1,
            serviceName: 'reservations',
            serviceVersion: 2,
            kind: 'system',
            payload: JSON.stringify({
              reservationId: 'rsv_pinned_original',
              expiresAt: 1,
            }),
          },
        })
      ).result,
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

    const parent = (await source.getServiceCommand({ serviceIndex: 1 })).result;
    if (parent._tag !== 'Success' || !parent.success) {
      expect.fail('Expected the pinned parent');
    }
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
      const position = {
        parentCommandId: parent.success.id,
        operationIndex: serviceIndex - 2,
      };
      await runInDurableObject(source, ({ db, schema }) => {
        db.insert(schema.externalInvocationProgress)
          .values({
            serviceVersion: 2,
            lastEnqueueIndex: serviceIndex - 1,
            acknowledgedEnqueueIndex: 0,
          })
          .onConflictDoUpdate({
            target: schema.externalInvocationProgress.serviceVersion,
            set: { lastEnqueueIndex: serviceIndex - 1 },
          })
          .run();
        const pending = {
          ...position,
          externalContractName: 'probeReservationWork',
          externalContractVersion: 2,
          serviceVersion: 2,
          enqueueIndex: serviceIndex - 1,
          parentServiceIndex: 1,
        };
        db.insert(schema.pendingExternalOperations).values(pending).run();
        db.insert(schema.externalOperationOutbox)
          .values({
            ...pending,
            payload: JSON.stringify({ reservationId, mode }),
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
            externalOrigin: position,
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
    expect(providerCalls).toEqual([
      expect.stringMatching(/^provider\/rsv_pinned_adapted\/2\//),
      expect.stringMatching(/^provider\/rsv_pinned_mapping_failure\/2\//),
      expect.stringMatching(/^provider\/rsv_pinned_unsupported\/2\//),
    ]);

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
          { timeout: 5_000 },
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

    expect(
      (
        await source.admitDirectSystemCommand({
          command: {
            commandName: 'createReservation',
            contractVersion: 1,
            serviceName: 'reservations',
            serviceVersion: 2,
            kind: 'system',
            payload: JSON.stringify({
              reservationId: 'rsv_pinned_next',
              expiresAt: 5,
            }),
          },
        })
      ).result,
    ).toMatchObject({
      _tag: 'Success',
      success: { serviceIndex: 7, serviceVersion: 2 },
    });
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
        externalOrigin: {
          parentCommandId: parent.success.id,
          operationIndex: 0,
        },
        outcome: { result: { _tag: 'Success' } },
      },
    });
    expect(
      (await olderHistory.getEvaluatedCommand({ serviceIndex: 3 })).result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        externalOrigin: {
          parentCommandId: parent.success.id,
          operationIndex: 1,
        },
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
        externalOrigin: {
          parentCommandId: parent.success.id,
          operationIndex: 2,
        },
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
  },
  20_000,
);
