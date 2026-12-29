import {
  ExternalOperationPositionSchema,
  ServiceNodePushSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeSystemApi } from '@zerospin/sdk/server';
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
import { getTableName, sql } from 'drizzle-orm';
import * as Effect from 'effect/Effect';
import * as Fiber from 'effect/Fiber';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import {
  getServiceVersionArchive,
  getServiceVersionChain,
} from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { admitExternalContinuation } from '../../src/ServiceChain/admitExternalContinuation.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import { getServiceVersionRepo } from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import type { IServiceVersionRepo } from '../../src/ServiceVersionRepo/types.ts';
import { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { testIn } from '../workerdProject.ts';

import type {
  ExternalDeliveryControls,
  ExternalDeliveryRepo,
} from './externalDeliveryTestWorkers.ts';
import { pinnedOlderConfig, system } from './system.ts';

const reservationsSystemVersion =
  system.services.reservations.releases[2].actors.system.version;
const it = testIn('service-external-delivery');
const testDisconnect = testIn('service-external-delivery-disconnect');
const testPinnedReleases = testIn('service-external-delivery-pinned');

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

const window = { timeout: 5_000 };
const release = { serviceName: 'reservations', serviceVersion: 1 } as const;
const reservationWork = {
  ...release,
  kind: 'actor',
  actorName: 'system',
  actorVersion: 1,
  origin: 'system',
  commandName: 'performReservationWork',
  contractVersion: 1,
} as const;
const enqueueStep = 'assignment-awaiting-enqueue-acknowledgement';
const fixture = { systemId: getInstanceSystemId(), ...release };
const chainName = `sc_${fixture.systemId}/reservations`;
const source = () => env.SERVICE_CHAIN.getByName(chainName);
const catalog = () => env.SYSTEM_REPO.getByName('system');
const chainRegistration = () => ({
  repoType: 'ServiceChain',
  repoName: chainName,
  durableObjectId: env.SERVICE_CHAIN.idFromName(chainName).toString(),
  release,
  status: 'active',
});
const readCommand = async (serviceIndex: number) =>
  Effect.runPromise(
    readRpcEnvelope(await source().getServiceCommand({ serviceIndex })),
  );
const readProviderCalls = async () =>
  (await env.PINNED_PROVIDER.list({ prefix: 'provider/' })).objects.map(
    item => item.key,
  );
const readOutbox = () =>
  runInDurableObject(source(), ({ db, schema }) =>
    db.select().from(schema.externalOperationOutbox).all(),
  );
const readCompactedThrough = () =>
  runInDurableObject(
    source(),
    ({ db, schema }) =>
      db.select().from(schema.finalizedPosition).get()?.compactedThroughIndex,
  );
const holdChildOutcome = sql`CREATE TRIGGER hold_child_outcome BEFORE UPDATE OF outcome ON commands WHEN OLD.serviceIndex = 2 BEGIN SELECT RAISE(ABORT, 'hold-child-outcome'); END`;
const releaseChildOutcome = sql`DROP TRIGGER IF EXISTS hold_child_outcome`;
const getRepoControl = () =>
  env.EXTERNAL_DELIVERY_V1_REPO.getByName(
    `svr_${fixture.systemId}/reservations/1`,
  );
const resetControls = () =>
  Promise.all([
    env.EXTERNAL_DELIVERY_V1_CONTROL?.resetExternalDelivery(),
    env.EXTERNAL_DELIVERY_V2_CONTROL?.resetExternalDelivery(),
  ]);
const getRepo = () =>
  Effect.runPromise(getServiceVersionRepo({ key: fixture }));
async function getRepoRows(
  repo: Pick<IServiceVersionRepo, 'getRepoTableRows'>,
  tableName: string,
) {
  const { result } = await repo.getRepoTableRows({ tableName });
  if (result._tag === 'Failure') throw new Error(result.failure.code);
  return result.success.rows;
}

const getMaterialization = async (
  repo: Pick<IServiceVersionRepo, 'getRepoTableRows'>,
) => ({
  resources: await getRepoRows(repo, getTableName(reservationV1.drizzleSchema)),
  head: await getRepoRows(repo, 'materializationHead'),
});
beforeEach(async () => {
  await reset();
  await resetControls();

  const systemRepo = catalog();
  const releases = env.PINNED_OLDER_SERVICE_REPO
    ? [pinnedOlderConfig().system, system]
    : [system];
  for (const current of releases) {
    const spec = makeSystemSpec({ system: current });
    expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
  }
  expect((await systemRepo.initialize()).result._tag).toBe('Success');
  for (const serviceVersion of [1, 2]) {
    const key = { ...fixture, serviceVersion };
    const [history, archive] = await Promise.all([
      Effect.runPromise(getServiceVersionChain({ key })),
      Effect.runPromise(
        getServiceVersionArchive({ key: { ...key, firstServiceIndex: 1 } }),
      ),
    ]);
    expect(
      (await history.getEvaluatedCommand({ serviceIndex: 1 })).result,
    ).toEqual({
      _tag: 'Success',
      success: null,
    });
    expect(await getRepoRows(archive, 'commands')).toEqual([]);
  }

  const chain = source();
  expect((await chain.executeCommandsThrough(0)).result._tag).toBe('Success');
  await runDurableObjectAlarm(chain);
  await runInDurableObject(chain, (_, { storage }) => storage.deleteAlarm());
});
afterEach(async () => {
  await resetControls();
  vi.restoreAllMocks();
  await reset();
});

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
    chain.admitDirectCommand({
      command: {
        kind: 'actor',
        actorName: 'system',
        actorVersion: 1,
        origin: 'system',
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
    expect((await catalog().reconcileReleaseUse(release)).result).toMatchObject(
      {
        success: [
          {
            ...chainRegistration(),
            registrationId: expect.any(String),
            work: [{ step: 'admission-in-progress' }],
          },
        ],
      },
    );
    expect(await readCommand(1)).toBeNull();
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

  for (const phase of ['remove interrupted grant', 'confirm removal']) {
    expect(
      (await catalog().reconcileReleaseUse(release)).result,
      phase,
    ).toEqual({ _tag: 'Success', success: [] });
    expect(inspect, phase).toHaveBeenCalledOnce();
  }
  expect(await readCommand(1)).toBeNull();
});

it('preserves a fresh ServiceChain grant when an older idle inspection replies', async () => {
  const chain = source();
  const completed = await chain.executeDirectCommand({
    command: {
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      ...release,
      commandName: 'createReservation',
      contractVersion: 1,
      payload: JSON.stringify({ reservationId: 'rsv_initial', expiresAt: 1 }),
    },
  });
  expect(completed.result).toMatchObject({
    success: { _tag: 'Success' },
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
  const cleanup = catalog().reconcileReleaseUse(release);
  try {
    await expect
      .poll(() => idleRegistrationId, window)
      .toEqual(expect.any(String));
    using registrations = vi.spyOn(SystemRepo.prototype, 'registerReleaseUse');
    const admitted = await chain.admitDirectCommand({
      command: {
        ...reservationWork,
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

    await expect
      .poll(readOutbox, window)
      .toMatchObject([{ parentServiceIndex: 2, enqueueIndex: 1 }]);
    const [row] = await readOutbox();
    sendReply.resolve();
    expect((await cleanup).result).toMatchObject({ success: [] });
    const active = {
      ...chainRegistration(),
      registrationId: fresh.registrationId,
    };
    const assignment = {
      step: enqueueStep,
      ...operationPosition(row),
      enqueueIndex: 1,
      serviceIndex: 2,
    };
    const blockers = await catalog().reconcileReleaseUse(release);
    expect(blockers.result).toMatchObject({
      success: [{ ...active, work: [assignment] }],
    });
  } finally {
    sendReply.resolve();
    await Promise.all([cleanup, control.holdEnqueue(null)]);
  }
  await expect
    .poll(() => catalog().reconcileReleaseUse(release), window)
    .toMatchObject({ result: { success: [] } });
  // Let both releases finish replay before the fixture removes their history.
  await runInDurableObject(chain, instance =>
    Effect.runPromise(instance.replayCommandsFanout.drain()),
  );
});

// 1. Hold dispatch. 2. Admit the child. 3. Hold the next assignment.
it('covers the admitted continuation and the next v1 assignment with the same registration', async () => {
  const repo = await getRepo();
  const control = getRepoControl();
  // 1. Block the first enqueue and the child outcome.
  await control.holdEnqueue(1);
  await runInDurableObject(source(), ({ db }) => {
    db.run(holdChildOutcome);
  });
  try {
    const admitted = await source().admitDirectCommand({
      command: {
        ...reservationWork,
        payload: JSON.stringify({
          reservationId: 'rsv_foreground',
          mode: 'success',
          expiresAt: 1,
        }),
      },
    });
    expect(admitted.result).toMatchObject({ success: { serviceIndex: 1 } });
    await expect
      .poll(readOutbox, window)
      .toMatchObject([{ parentServiceIndex: 1, enqueueIndex: 1 }]);
    const [first] = await readOutbox();
    const position = operationPosition(first);
    expect(await getRepoRows(repo, 'externalInvocations')).toEqual([]);
    const firstStep = { step: enqueueStep, ...position, enqueueIndex: 1 };
    const blockers = (await catalog().reconcileReleaseUse(release)).result;
    if (blockers._tag === 'Failure') expect.fail(blockers.failure.code);
    const active = {
      ...chainRegistration(),
      registrationId: expect.any(String),
    };
    expect(blockers.success).toMatchObject([{ ...active, work: [firstStep] }]);
    const [registration] = blockers.success;
    // 2. Let the child reach admission without finalizing it.
    await control.holdEnqueue(2);
    await expect
      .poll(() => readCommand(2), window)
      .toMatchObject({ externalOrigin: position, outcome: null });
    await expect
      .poll(() => getRepoRows(repo, 'externalInvocations'), window)
      .toEqual([]);
    const child = {
      step: 'command-awaiting-outcome',
      commandId: expect.stringMatching(/^cmd_reservations_/),
      serviceIndex: 2,
    };
    expect((await catalog().reconcileReleaseUse(release)).result).toMatchObject(
      { success: [{ ...registration, work: [child] }] },
    );
    // 3. Finalize the child while the next assignment stays held.
    await runInDurableObject(source(), ({ db }) => {
      db.run(releaseChildOutcome);
    });
    await expect
      .poll(readOutbox, window)
      .toMatchObject([{ parentServiceIndex: 2, enqueueIndex: 2 }]);
    const [second] = await readOutbox();
    const next = {
      step: enqueueStep,
      ...operationPosition(second),
      enqueueIndex: 2,
    };
    expect((await catalog().reconcileReleaseUse(release)).result).toMatchObject(
      { success: [{ ...registration, work: [next] }] },
    );
  } finally {
    await control.holdEnqueue(null);
    await runInDurableObject(source(), ({ db }) => {
      db.run(releaseChildOutcome);
    });
  }
  await expect
    .poll(() => readCommand(3), window)
    .toMatchObject({
      outcome: {
        _tag: 'Failure',
        failure: { code: 'fixture-continuation-failed' },
      },
    });
  await expect
    .poll(() => catalog().reconcileReleaseUse(release), window)
    .toMatchObject({ result: { success: [] } });
});

it.each([
  {
    field: 'parentCommandId',
    changed: { parentCommandId: 'rsv_wrong_prefix' },
  },
  { field: 'operationIndex', changed: { operationIndex: -1 } },
  { field: 'parentServiceIndex', changed: { parentServiceIndex: 0 } },
  { field: 'enqueueIndex', changed: { enqueueIndex: 0 } },
  { field: 'externalContractName', changed: { externalContractName: '' } },
  { field: 'externalContractVersion', changed: { externalContractVersion: 0 } },
  { field: 'foreign parent', changed: { parentAggregateIndex: 1 } },
] as const)(
  'rejects an invalid invocation $field before recording or dispatching work',
  async ({ changed }) => {
    const repo = await getRepo();
    const assignment = {
      parentCommandId: 'cmd_parent',
      operationIndex: 0,
      parentServiceIndex: 1,
      enqueueIndex: 1,
      externalContractName: 'probeReservationWork',
      externalContractVersion: 1,
      payload: { reservationId: 'rsv_invalid', userId: null, mode: 'success' },
      ...changed,
    } as const;
    const before = await getMaterialization(repo);
    // @ts-expect-error The malformed parent ID crosses a real RPC boundary.
    expect((await repo.enqueueInvocation(assignment)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'external-invocation-invalid' },
    });
    expect(await getRepoRows(repo, 'externalInvocations')).toEqual([]);
    expect(await getRepoRows(repo, 'externalInvocationProgress')).toEqual([]);
    expect(await getMaterialization(repo)).toEqual(before);
    expect(await readProviderCalls()).toEqual([]);
  },
);

// 1. Disconnect during lookup 42. 2. Recover and finish 43. 3. Release 42.
testDisconnect(
  'admits the Users@1 username for 43 before the held lookup for 42 after a disconnect and ServiceChain restart',
  async () => {
    const repo = await getRepo();
    const control = getRepoControl();
    const first = { reservationId: 'rsv_42', userId: 'usr_42' };
    const second = { reservationId: 'rsv_43', userId: 'usr_43' };
    const lookup = {
      ...release,
      kind: 'actor',
      actorName: 'system',
      actorVersion: 1,
      origin: 'system',
      commandName: 'requestReservationUsername',
      contractVersion: 1,
    } as const;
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
      const created = await users.executeDirectCommand({
        command: {
          kind: 'actor',
          actorName: 'system',
          actorVersion: 1,
          origin: 'system',
          serviceName: 'users',
          serviceVersion: 1,
          commandName: 'createUser',
          contractVersion: 1,
          payload: JSON.stringify(payload),
        },
      });
      expect(created.result).toMatchObject({
        success: { _tag: 'Success' },
      });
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
      // 1. Keep the first reply and enqueue acknowledgement outstanding.
      await control.setLostEnqueueReplyIndex(1);
      const waiter = vi.spyOn(ServiceChain.prototype, 'executeDirectCommand');
      const command = { ...lookup, payload: JSON.stringify(first) };
      const call = Promise.allSettled([
        api.executeServiceCommand({ traceContext: null, args: [{ command }] }),
      ]);
      try {
        heldReplies = await vi.waitFor(async () => {
          const replies = await heldUsernameReplies();
          expect(replies).toMatchObject([{ username: 'juniper' }]);
          return replies;
        }, window);
        const [pending] = await readOutbox();
        if (!pending) expect.fail('Expected the unacknowledged assignment');
        const position = operationPosition(pending);
        assignment = {
          ...position,
          parentServiceIndex: 1,
          enqueueIndex: 1,
          externalContractName: 'probeReservationWork',
          externalContractVersion: 1,
          payload: { ...first, mode: 'success' },
        };
        expect(pending).toMatchObject({
          ...assignment,
          serviceVersion: 1,
          payload: expect.any(String),
        });
        expect(
          Schema.decodeSync(Schema.fromJsonString(Schema.Json))(
            pending.payload,
          ),
        ).toEqual(assignment.payload);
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
          .poll(() => control.getInspectionCount(position), window)
          .toBeGreaterThan(1);
        const before = await repo.inspectInvocation(position);
        expect(
          (await repo.enqueueInvocation({ ...assignment, enqueueIndex: 3 }))
            .result,
        ).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'external-invocation-enqueue-gap' },
        });
        expect((await repo.inspectInvocation(position)).result).toEqual(
          before.result,
        );
        expect(await readProviderCalls()).toHaveLength(1);
      } finally {
        socket.close(1000, 'caller disconnected');
        expect(await call).toMatchObject([
          { status: 'rejected', reason: expect.any(Error) },
        ]);
      }
      // The Chain stops its waiter independently of the failed WebSocket call.
      await expect(waiter.mock.results[0]?.value).resolves.toMatchObject({
        result: {
          _tag: 'Failure',
          failure: { code: 'foreground-caller-disconnected' },
        },
      });
      const position = operationPosition(assignment);
      const deliveries = (await control.getEnqueueDeliveries()).length;
      const afterDisconnect = await control.getInspectionCount(position);
      // The live Chain must retry enqueue without resuming the caller's inspections.
      await expect
        .poll(async () => (await control.getEnqueueDeliveries()).length, window)
        .toBeGreaterThan(deliveries);
      expect(await control.getInspectionCount(position)).toBe(afterDisconnect);
      expect(await heldUsernameReplies()).toEqual(heldReplies);
      // 2. Recover the assignment before starting the second lookup.
      await evictDurableObject(source());
      const attemptsBeforeRecovery = (await control.getEnqueueDeliveries())
        .length;
      await control.setLostEnqueueReplyIndex(null);
      const completed = await source().executeDirectCommand({
        command: { ...lookup, payload: JSON.stringify(second) },
      });
      expect(completed.result).toMatchObject({
        success: { _tag: 'Success' },
      });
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
        payload: second,
      });
      expect(await readCommand(3)).toMatchObject({
        ...release,
        serviceIndex: 3,
        externalOrigin: operationPosition(next.assignment),
        commandName: 'completeReservationProbe',
        payload: JSON.stringify({
          reservationId: 'rsv_43',
          observation: 'rowan',
        }),
        outcome: { _tag: 'Success' },
      });
      await scheduler.wait(45_000);
      await control.runInvocationAlarm();
      expect(await control.getInspectionCount(position)).toBe(afterDisconnect);
      const running = {
        step: 'running',
        enqueueIndex: 1,
        ...position,
      };
      const retired = (await catalog().retireRelease(release)).result;
      expect(retired).toMatchObject({
        success: {
          status: 'blocked',
          release,
          blockers: expect.arrayContaining([
            expect.objectContaining({
              ...chainRegistration(),
              work: expect.arrayContaining([expect.objectContaining(running)]),
            }),
          ]),
        },
      });
      expect(await heldUsernameReplies()).toEqual(heldReplies);
      expect(await readCommand(4)).toBeNull();
    } finally {
      // 3. Only the Users reply can now finish the first child.
      if (socket.readyState === WebSocket.OPEN) socket.close();
      await Promise.all([
        control.setLostEnqueueReplyIndex(null),
        env.PINNED_PROVIDER.put('release/findUsername/usr_42', 'ready'),
      ]);
    }
    await expect
      .poll(() => readCommand(4), window)
      .toMatchObject({
        ...release,
        serviceIndex: 4,
        externalOrigin: operationPosition(assignment),
        commandName: 'completeReservationProbe',
        payload: JSON.stringify({
          reservationId: 'rsv_42',
          observation: 'juniper',
        }),
        outcome: { _tag: 'Success' },
      });
    await expect
      .poll(() => getRepoRows(repo, 'externalInvocations'), window)
      .toEqual([]);
    expect((await repo.enqueueInvocation(assignment)).result).toEqual({
      _tag: 'Success',
      success: { acknowledgedEnqueueIndex: 2 },
    });
    expect(await readProviderCalls()).toEqual([
      expect.stringMatching(/^provider\/rsv_42\/1\//),
      expect.stringMatching(/^provider\/rsv_43\/1\//),
    ]);
    expect(await heldUsernameReplies()).toEqual([]);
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
    const first = await source().admitDirectCommand({
      command: {
        ...reservationWork,
        payload: JSON.stringify({
          reservationId: 'rsv_before_ack',
          mode: 'noop',
          expiresAt: 1,
        }),
      },
    });
    expect(first.result).toMatchObject({ success: { serviceIndex: 1 } });
    await expect
      .poll(readOutbox, window)
      .toMatchObject([
        { parentServiceIndex: 1, enqueueIndex: 1, serviceVersion: 1 },
      ]);
    const [pending] = await readOutbox();
    await expect
      .poll(() => readCommand(2), window)
      .toMatchObject({
        externalOrigin: operationPosition(pending),
        ...release,
        commandName: 'completeReservationProbe',
        payload: JSON.stringify({
          reservationId: 'rsv_before_ack',
          observation: 'external-request-failed',
        }),
      });
    const next = await source().admitDirectCommand({
      command: {
        ...reservationWork,
        payload: JSON.stringify({
          reservationId: 'rsv_next',
          mode: 'noop',
          expiresAt: 1,
        }),
      },
    });
    expect(next.result).toMatchObject({ success: { serviceIndex: 3 } });
    const { result } = await source().executeDirectCommand({
      command: {
        kind: 'actor',
        actorName: 'system',
        actorVersion: reservationsSystemVersion,
        origin: 'system',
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
      success: { _tag: 'Success' },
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
  await expect.poll(readOutbox, window).toEqual([]);
  expect(await readCommand(7)).toBeNull();
}, 15_000);

// 1. Interrupt each local write. 2. Freeze the submission. 3. Recover its acknowledgement.
it('recovers the durable phase and resends the exact continuation after a lost acknowledgement', async () => {
  const repo = await getRepo();
  const control = getRepoControl();
  const reservationId = 'rsv_repeat_write';
  const provider = env.EXTERNAL_DELIVERY_V1_CONTROL;
  const rows = () => getRepoRows(repo, 'externalInvocations');

  // 1. Wait for each trigger before inspecting the rolled-back state.
  const activationId = await control.getActivationId();
  await control.setInvocationFault('claim');
  const original = await source().admitDirectCommand({
    command: {
      ...reservationWork,
      payload: JSON.stringify({ reservationId, mode: 'noop', expiresAt: 1 }),
    },
  });
  expect(original.result).toMatchObject({ success: { serviceIndex: 1 } });
  const errors = () => control.readBackgroundErrors();
  await expect
    .poll(errors, window)
    .toContainEqual(expect.stringContaining('fixture-invocation-claim'));
  const pending = await rows();
  expect(pending).toMatchObject([{ status: 'queued', enqueueIndex: 1 }]);
  const [queued] = pending;
  const write = operationPosition(queued);
  const invocation = { ...write, enqueueIndex: 1 };
  const blockers = (await catalog().reconcileReleaseUse(release)).result;
  expect(blockers).toMatchObject({
    success: [
      {
        ...chainRegistration(),
        registrationId: expect.any(String),
        work: expect.arrayContaining([
          expect.objectContaining({ step: 'queued', ...invocation }),
        ]),
      },
    ],
  });
  if (blockers._tag === 'Failure') expect.fail(blockers.failure.code);
  const [registration] = blockers.success;
  expect(await readProviderCalls()).toEqual([]);
  await control.setInvocationFault('outcome');
  await control.runInvocationAlarm();
  await expect
    .poll(errors, window)
    .toContainEqual(expect.stringContaining('fixture-invocation-outcome'));
  expect(await rows()).toMatchObject([
    { status: 'running', externalOutcome: null, submission: null },
  ]);
  const running = expect.objectContaining({ ...invocation, step: 'running' });
  expect((await catalog().reconcileReleaseUse(release)).result).toMatchObject({
    success: [{ ...registration, work: expect.arrayContaining([running]) }],
  });
  expect(await control.readInvocationAlarm()).not.toBeNull();
  expect(await control.getActivationId()).toBe(activationId);
  expect(await provider.getProbePayloadBuilds()).toEqual([]);
  await control.setInvocationFault('submission');
  await control.runInvocationAlarm();
  await expect
    .poll(errors, window)
    .toContainEqual(expect.stringContaining('fixture-invocation-submission'));
  expect(await rows()).toMatchObject([
    { status: 'observed', submission: null },
  ]);
  const observed = expect.objectContaining({ ...invocation, step: 'observed' });
  expect((await catalog().reconcileReleaseUse(release)).result).toMatchObject({
    success: [{ ...registration, work: expect.arrayContaining([observed]) }],
  });
  const calls = await readProviderCalls();
  expect(calls.length).toBeGreaterThanOrEqual(2);
  const payload = { reservationId, mode: 'success' };
  for (const key of calls) {
    expect(key).toMatch(/^provider\/rsv_repeat_write\/1\//);
    expect(await (await env.PINNED_PROVIDER.get(key))?.json()).toEqual(payload);
  }
  expect(
    await (
      await env.PINNED_PROVIDER.get('reservation/rsv_repeat_write')
    )?.json(),
  ).toEqual(payload);

  // 2. Keep the exact submission when ServiceChain is unavailable.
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
    .poll(errors, window)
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
  expect(await readCommand(2)).toBeNull();
  const frozen = admissions.mock.calls[0]![0];
  expect(frozen.command.branch).toBe('onSuccess');
  const forged = await runInDurableObject(source(), instance =>
    admit.call(instance, {
      ...frozen,
      command: { ...frozen.command, branch: 'onFailure' },
    }),
  );
  expect(forged.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'external-continuation-assignment-mismatch' },
  });
  expect(await readCommand(2)).toBeNull();
  const builds = await provider.getProbePayloadBuilds();
  expect(builds).toContain('success/' + reservationId);
  // 3. Lose one reply and reject a stale index before accepting a valid acknowledgement.
  await evictDurableObject(control);
  admissionFault = 'after';
  const recovered = getRepoControl();
  expect(await recovered.getActivationId()).not.toBe(activationId);
  await recovered.runInvocationAlarm();
  await expect
    .poll(() => recovered.readBackgroundErrors(), window)
    .toContainEqual(expect.stringContaining('Lost admission reply'));
  expect(await rows()).toEqual(stored);
  const admitted = await readCommand(2);
  expect(admitted).toMatchObject({
    externalOrigin: write,
    payload: JSON.stringify({ reservationId, observation: 'completed' }),
  });
  await expect.poll(readCompactedThrough, window).toBe(2);
  const submitting = expect.objectContaining({
    ...invocation,
    step: 'submitting',
  });
  expect((await catalog().reconcileReleaseUse(release)).result).toMatchObject({
    success: [{ ...registration, work: expect.arrayContaining([submitting]) }],
  });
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
  expect((await catalog().reconcileReleaseUse(release)).result).toMatchObject({
    success: [],
  });
  expect(await readProviderCalls()).toEqual(calls);
  expect(await provider.getProbePayloadBuilds()).toEqual(builds);
  expect(await readCommand(2)).toMatchObject({
    id: admitted?.id,
    externalOrigin: write,
  });
  expect(await readCommand(3)).toBeNull();
}, 15_000);

// 1. Compete while both providers are held. 2. Finish the sibling independently.
it('returns a verified conflict with an unfinished sibling and preserves the parent outcome', async () => {
  const repo = await getRepo();
  const rows = () => getRepoRows(repo, 'externalInvocations');
  const reservationId = 'rsv_conflict';
  const waiting = source().executeDirectCommand({
    command: {
      ...reservationWork,
      payload: JSON.stringify({ reservationId, mode: 'noop', expiresAt: 1 }),
    },
  });
  let position: typeof ExternalOperationPositionSchema.Type;
  try {
    await expect.poll(rows, window).toHaveLength(2);
    const [, second] = await runInDurableObject(source(), ({ db, schema }) =>
      db
        .select()
        .from(schema.pendingExternalOperations)
        .orderBy(schema.pendingExternalOperations.enqueueIndex)
        .all(),
    );
    position = operationPosition(second);
    const original = await readCommand(1);
    expect(original).toMatchObject({
      outcome: { _tag: 'Success' },
    });
    // 1. Admit different content before the provider can submit.
    const competingCommand = {
      kind: 'continuation',
      origin: 'external',
      branch: 'onSuccess',
      ...release,
      commandName: 'completeReservationProbe',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId,
        observation: 'different content',
      }),
    } as const;
    const competing = {
      ...position,
      parentServiceIndex: 1,
      failure: null,
      command: competingCommand,
    };
    const refused = await source().admitExternalContinuation(competing);
    expect(refused.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'external-continuation-assignment-mismatch' },
    });
    expect(await readCommand(2)).toBeNull();
    // Exercise recovery from a conflicting durable admission even though the
    // current provider has not submitted a result yet.
    const admitted = await runInDurableObject(source(), ({ db, key }) =>
      Effect.runPromise(
        admitExternalContinuation({
          db,
          key,
          submission: competing,
          admission: () => Effect.void,
          readSubmission: () => Effect.succeed(competing),
          commitWithRecovery: effect => effect,
          readPage: () => Effect.die('Expected pending assignment'),
        }),
      ),
    );
    expect(admitted).toEqual({ serviceIndex: 2 });
    await env.PINNED_PROVIDER.put('release/rsv_conflict', 'ready');
    const conflict = {
      code: 'external-continuation-content-conflict',
      extra: { ...release, ...position, serviceIndex: 2 },
    };
    await expect(waiting).resolves.toMatchObject({
      result: { _tag: 'Failure', failure: conflict },
    });
    expect(await readCommand(1)).toEqual(original);
    expect(await readCommand(2)).toMatchObject({
      ...competingCommand,
      externalOrigin: position,
    });
    const submission = {
      parentServiceIndex: 1,
      command: {
        ...competingCommand,
        payload: JSON.stringify({ reservationId, observation: 'completed' }),
      },
      failure: null,
    };
    const invocation = { status: 'conflict', conflict, submission };
    await expect
      .poll(() => repo.inspectInvocation(position), window)
      .toMatchObject({ result: { success: { invocation } } });
    expect(await readCommand(3)).toBeNull();
  } finally {
    await env.PINNED_PROVIDER.put('release/rsv_conflict', 'ready');
    // 2. The sibling can finish while the conflict still blocks retirement.
    await env.PINNED_PROVIDER.put('release/rsv_sibling', 'ready');
  }
  await expect
    .poll(() => readCommand(3), window)
    .toMatchObject({
      payload: JSON.stringify({
        reservationId: 'rsv_sibling',
        observation: 'completed',
      }),
      outcome: { _tag: 'Success' },
    });
  await expect
    .poll(rows, window)
    .toMatchObject([{ status: 'conflict', submission: expect.any(String) }]);
  const retained = await rows();
  expect(operationPosition(retained[0])).toEqual(position);
  const retired = await catalog().retireRelease(release);
  const blocked = {
    step: 'conflict',
    ...position,
    enqueueIndex: 2,
    conflict: {
      code: 'external-continuation-content-conflict',
      extra: { ...release, ...position, serviceIndex: 2 },
    },
  };
  expect(retired.result).toMatchObject({
    _tag: 'Success',
    success: {
      status: 'blocked',
      release,
      blockers: [{ ...chainRegistration(), work: [blocked] }],
    },
  });
  await getRepoControl().runInvocationAlarm();
  expect(await rows()).toEqual(retained);
  expect(await readProviderCalls()).toHaveLength(2);
}, 15_000);

// 1. Hold the admitted child. 2. Compare retries before and after retirement.
it('redelivers the original mapper failure from published history after reservations@1 retires', async () => {
  const chain = source();
  const parentCommand = {
    ...reservationWork,
    payload: JSON.stringify({
      reservationId: 'rsv_mapper_failure',
      mode: 'noop',
      expiresAt: 1,
    }),
  } as const;
  // 1. Keep the admitted child in the Chain suffix.
  await runInDurableObject(chain, ({ db }) => {
    db.run(holdChildOutcome);
  });
  const parent = await chain.admitDirectCommand({
    command: parentCommand,
  });
  expect(parent.result).toMatchObject({ success: { serviceIndex: 1 } });
  await expect
    .poll(() => readCommand(2), window)
    .toMatchObject({
      ...release,
      commandName: 'completeReservationProbe',
      payload: null,
      payloadFailure: { code: 'external-continuation-payload-failed' },
      outcome: null,
    });
  const child = await readCommand(2);
  if (
    child?.kind !== 'continuation' ||
    child.origin !== 'external' ||
    !child.payloadFailure ||
    !child.externalOrigin
  ) {
    expect.fail('Expected the failed system child');
  }
  const {
    serviceIndex,
    outcome: _outcome,
    payloadFailure: failure,
    id: _id,
    externalOrigin: position,
    ...command
  } = child;
  const submission = { ...position, parentServiceIndex: 1, command, failure };
  const mismatch = { code: 'external-continuation-assignment-mismatch' };
  const conflict = {
    code: 'external-continuation-content-conflict',
    extra: { ...release, ...position, serviceIndex },
  };
  // 2. Repeat the same denials against the published child.
  for (const phase of ['retained', 'retired']) {
    if (phase === 'retired') {
      await runInDurableObject(chain, ({ db }) => {
        db.run(releaseChildOutcome);
      });
      await expect.poll(readCompactedThrough, window).toBe(serviceIndex);
      const archive = await Effect.runPromise(
        getServiceVersionArchive({ key: { ...fixture, firstServiceIndex: 1 } }),
      );
      const decodeJson = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Json),
      );
      await expect
        .poll(async () => {
          const rows = await getRepoRows(archive, 'commands');
          const row = rows.find(item => item.serviceIndex === serviceIndex);
          return (
            row && {
              ...row,
              payloadFailure: decodeJson(row.payloadFailure),
              outcome: decodeJson(row.outcome),
            }
          );
        }, window)
        .toMatchObject({
          ...command,
          serviceIndex,
          payloadFailure: failure,
          outcome: { _tag: 'Failure', failure },
        });
      await expect
        .poll(() => catalog().retireRelease(release), window)
        .toMatchObject({
          result: { _tag: 'Success', success: { status: 'retired', release } },
        });
      expect(
        (await chain.admitDirectCommand({ command: parentCommand })).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'owner-release-retired' },
      });
    }
    const before = await readCommand(2);
    expect((await chain.admitExternalContinuation(submission)).result).toEqual({
      _tag: 'Success',
      success: { serviceIndex },
    });
    const differentFailure = {
      ...failure,
      message: 'Different mapper failure',
    };
    const unavailable = { code: 'external-admitted-command-unavailable' };
    const missing = { operationIndex: position.operationIndex + 1 };
    for (const [field, input, change, expected = conflict] of [
      ['parentCommandId', { parentCommandId: 'cmd_other' }, {}, mismatch],
      ['parentServiceIndex', { parentServiceIndex: 2 }, {}, mismatch],
      ['operationIndex', missing, {}, unavailable],
      ['serviceName', {}, { serviceName: 'users' }],
      ['serviceVersion', {}, { serviceVersion: 2 }],
      ['commandName', {}, { commandName: 'createReservation' }],
      ['contractVersion', {}, { contractVersion: 2 }],
      ['payload', {}, { payload: '{}' }],
      ['failure', { failure: differentFailure }, {}],
    ] as const) {
      const retry = await chain.admitExternalContinuation({
        ...submission,
        ...input,
        command: { ...command, ...change },
      });
      expect(retry.result, phase + ' ' + field).toMatchObject({
        _tag: 'Failure',
        failure: expected,
      });
      expect(await readCommand(2), field).toEqual(before);
      expect(await readCommand(3), field).toBeNull();
    }
    expect(await readProviderCalls()).toHaveLength(1);
  }
}, 15_000);

it('interrupts only the HTTP wait while ServiceChain finishes the admitted descendants', async () => {
  const control = getRepoControl();
  await control.holdEnqueue(2);
  using waiter = vi.spyOn(ServiceChain.prototype, 'executeDirectCommand');
  using fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const api = makeSystemApi({
    url: 'https://instance.test',
    secretKey: 'sk_dev',
  });
  const reservations = api.getServiceApi(
    system.services.reservations.releases[1],
  );
  const caller = Effect.runFork(
    reservations.actors.system().performReservationWork({
      reservationId: 'rsv_foreground',
      expiresAt: 45,
      mode: 'success',
    }),
  );
  try {
    await expect
      .poll(readOutbox, window)
      .toMatchObject([{ parentServiceIndex: 2, enqueueIndex: 2 }]);
    const [pending] = await readOutbox();
    const position = operationPosition(pending);
    await expect
      .poll(() => control.getInspectionCount(position), window)
      .toBeGreaterThan(0);
    await Effect.runPromise(Fiber.interrupt(caller));
    const [request] = fetch.mock.calls[0]!;
    expect(request instanceof Request && request.signal.aborted).toBe(true);
    await expect(waiter.mock.results[0]?.value).resolves.toMatchObject({
      result: {
        _tag: 'Failure',
        failure: { code: 'foreground-caller-disconnected' },
      },
    });
    const stopped = await control.getInspectionCount(position);
    await control.holdEnqueue(null);
    await expect.poll(readCompactedThrough, window).toBe(3);
    // admitExternalContinuation reads the frozen submission once. No caller polling resumes.
    expect(await control.getInspectionCount(position)).toBe(stopped + 1);
    expect(await readCommand(3)).toMatchObject({
      outcome: {
        _tag: 'Failure',
        failure: { code: 'fixture-continuation-failed' },
      },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    await control.holdEnqueue(null);
    await Effect.runPromise(Fiber.interrupt(caller));
  }
});

// 1. Hold the original reply. 2. Compare outcomes. 3. Replay without the branch.
it('waits through published descendants and returns the parent outcome when the grandchild refuses', async () => {
  // 1. Allow publication and compaction before the foreground reply.
  const control = getRepoControl();
  await env.PINNED_PROVIDER.put('hold-original', '');
  let returned = false;
  using fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const api = makeSystemApi({
    url: 'https://instance.test',
    secretKey: 'sk_dev',
  });
  const reservations = api.getServiceApi(
    system.services.reservations.releases[1],
  );
  const foreground = Effect.runPromise(
    reservations.actors.system().performReservationWork({
      reservationId: 'rsv_foreground',
      expiresAt: 45,
      mode: 'success',
    }),
  );
  const completed = foreground.then(outcome => {
    returned = true;
    return outcome;
  });
  try {
    await expect
      .poll(() => env.PINNED_PROVIDER.head('reading-original'), window)
      .not.toBeNull();
    await expect.poll(readCompactedThrough, window).toBe(3);
    expect(returned).toBe(false);
  } finally {
    await env.PINNED_PROVIDER.delete('hold-original');
  }
  const outcome = await completed;
  await expect.poll(readCompactedThrough, window).toBe(3);

  // 2. A refused grandchild cannot replace the original outcome.
  const parent = await readCommand(1);
  expect(parent?.outcome).toMatchObject({ _tag: 'Success' });
  expect(outcome).toEqual(parent?.outcome);
  expect(fetch).toHaveBeenCalledTimes(1);
  const observation = await readCommand(2);
  const child = await readCommand(3);
  if (!parent || !observation || !child)
    expect.fail('Missing external continuation');
  expect(observation).toMatchObject({
    externalOrigin: { parentCommandId: parent.id, operationIndex: 1 },
  });
  expect(
    await control.getInspectionCount({
      parentCommandId: parent.id,
      operationIndex: 1,
    }),
  ).toBeGreaterThan(0);
  expect(
    await control.getInspectionCount({
      parentCommandId: observation.id,
      operationIndex: 0,
    }),
  ).toBeGreaterThan(0);
  expect(child).toMatchObject({
    kind: 'continuation',
    origin: 'external',
    branch: 'onSuccess',
    externalOrigin: { parentCommandId: observation.id, operationIndex: 0 },
    commandName: 'rejectProbeObservation',
    payload: JSON.stringify({ reservationId: 'rsv_foreground_child' }),
    outcome: {
      _tag: 'Failure',
      failure: { code: 'fixture-continuation-failed' },
    },
  });

  // 3. V2 removed the emitting extension and its external branch. The recorded
  // continuation still evaluates through the retained owner contract.
  const rebuilt = await Effect.runPromise(
    getServiceVersionChain({ key: { ...fixture, serviceVersion: 2 } }),
  );
  await runInDurableObject(source(), instance =>
    Effect.runPromise(instance.replayCommandsFanout.drain()),
  );
  expect(await rebuilt.getEvaluatedCommand({ serviceIndex: 3 })).toMatchObject({
    result: { _tag: 'Success', success: { ...child, operations: [] } },
  });
  expect(
    await env.EXTERNAL_DELIVERY_V1_CONTROL.getReservationWorkRequests(),
  ).toEqual(['rsv_foreground']);
  expect(
    await env.EXTERNAL_DELIVERY_V2_CONTROL.getReservationWorkRequests(),
  ).toEqual([]);
  expect(await readProviderCalls()).toEqual([
    expect.stringMatching(/^provider\/rsv_foreground_child\/1\//),
  ]);
  expect(await readCommand(4)).toBeNull();
  expect((await readCommand(1))?.outcome).toEqual(outcome);
}, 20_000);

it('admits a successful ordinary continuation for a recorded provider failure', async () => {
  const repo = await getRepo();
  const history = await Effect.runPromise(
    getServiceVersionChain({ key: fixture }),
  );
  const provider = env.EXTERNAL_DELIVERY_V1_CONTROL;
  const reservationId = 'rsv_authored_failure';
  const original = Schema.decodeUnknownSync(ServiceNodePushSchema)({
    ...release,
    commandName: 'performReservationWork',
    contractVersion: 1,
    payload: JSON.stringify({
      reservationId,
      expiresAt: 60_000,
      mode: 'externalExtension',
    }),
    kind: 'actor',
    actorName: 'operator',
    actorVersion: 1,
    claims: { identity: { userId: 'one' }, claims: { department: 'billing' } },
    nodeId: 'node_authored_failure',
    sessionName: 'operator',
    sessionId: 'sesn_authored_failure',
    sessionIndex: 1,
    pushIndex: 1,
  });
  await provider.refuseReservationWork(reservationId);
  expect(
    (await source().admitFromServiceNode({ commands: [original] })).result._tag,
  ).toBe('Success');
  await expect
    .poll(() => readCommand(2), window)
    .toMatchObject({ outcome: { _tag: 'Success' } });
  const parent = await Effect.runPromise(
    readRpcEnvelope(await history.getEvaluatedCommand({ serviceIndex: 1 })),
  );
  const external = parent?.operations[1];
  if (!parent || external?.operationName !== 'external') {
    expect.fail('Expected an authored external operation');
  }
  const child = await readCommand(2);
  expect(child).toMatchObject({
    ...release,
    kind: 'continuation',
    origin: 'external',
    branch: 'onFailure',
    commandName: 'recordReservationObservation',
    contractVersion: 1,
    externalOrigin: {
      parentCommandId: parent.id,
      operationIndex: external.operationIndex,
    },
    payload: JSON.stringify({ reservationId, observation: 'Failure' }),
    outcome: {
      _tag: 'Success',
      success: 'Failure',
      finalizedAt: expect.any(Date),
    },
  });
  expect(await provider.getReservationWorkRequests()).toEqual([reservationId]);
  expect((await source().executeCommandsThrough(2)).result._tag).toBe(
    'Success',
  );
  await expect
    .poll(() => history.getEvaluatedCommand({ serviceIndex: 2 }), window)
    .toMatchObject({
      result: { success: { ...child, operations: [] } },
    });
  expect(await readCommand(2)).toEqual(child);
  expect(await getMaterialization(repo)).toMatchObject({
    resources: [{ id: reservationId, expiresAt: 60_001 }],
    head: [{ serviceIndex: 2 }],
  });
  await expect.poll(readOutbox, window).toEqual([]);
  expect(await provider.getReservationWorkRequests()).toEqual([reservationId]);
}, 20_000);

// 1. Interrupt replay. 2. Compare release outcomes. 3. Verify both checkpoints.
testPinnedReleases(
  'replays source-validated continuations across independently pinned Service releases',
  async () => {
    const chain = source();
    const older = env.PINNED_OLDER_SERVICE_REPO.getByName(
      `svr_${fixture.systemId}/reservations/1`,
    );
    const newer = env.PINNED_NEWER_SERVICE_REPO.getByName(
      `svr_${fixture.systemId}/reservations/2`,
    );
    const olderHistory = env.PINNED_OLDER_SERVICE_VERSION_CHAIN.getByName(
      `svc_${fixture.systemId}/reservations/1`,
    );
    const newerHistory = env.PINNED_NEWER_SERVICE_VERSION_CHAIN.getByName(
      `svc_${fixture.systemId}/reservations/2`,
    );
    expect(
      Object.keys(pinnedOlderConfig().system.services.reservations.releases),
    ).toEqual(['1']);
    const v2 = { serviceName: 'reservations', serviceVersion: 2 } as const;
    // 1. Hold the source adapter until the older release refuses replay.
    const before = await getMaterialization(older);
    await env.PINNED_PROVIDER.put('replay-source-unavailable', '');
    const admitted = await chain.admitDirectCommand({
      command: {
        ...v2,
        kind: 'actor',
        actorName: 'system',
        actorVersion: reservationsSystemVersion,
        origin: 'system',
        commandName: 'createReservation',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_pinned_original',
          expiresAt: 1,
        }),
      },
    });
    expect(admitted.result).toMatchObject({
      success: { serviceIndex: 1, serviceVersion: 2 },
    });
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    expect(
      (await newer.readEvaluatedCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      success: { serviceVersion: 2, operations: [expect.any(Object)] },
    });
    expect((await older.catchupCommands(1)).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-replay-adapter-source-failed' },
    });
    expect((await olderHistory.getInputCheckpoint()).result).toMatchObject({
      success: { serviceIndex: 0 },
    });
    expect(await getMaterialization(older)).toEqual(before);
    await env.PINNED_PROVIDER.delete('replay-source-unavailable');
    expect((await older.catchupCommands(1)).result._tag).toBe('Success');
    expect(
      (await older.readEvaluatedCommand({ serviceIndex: 1 })).result._tag,
    ).toBe('Success');
    // 2. Each continuation is evaluated by both pinned releases.
    const parent = await readCommand(1);
    if (!parent) expect.fail('Expected the pinned parent');
    const success = { _tag: 'Success' };
    const unsupported = {
      _tag: 'Failure',
      failure: { code: 'service-contract-unsupported' },
    };
    const mappingFailure = {
      _tag: 'Failure',
      failure: { code: 'encode-command-payload-failed' },
    };
    const adapted = {
      commandName: 'completeReservationProbe',
      contractVersion: 2,
    };
    const recorded = { commandName: 'recordPinnedProbe', contractVersion: 1 };
    for (const [
      serviceIndex,
      reservationId,
      mode,
      callback,
      sourceResult,
      replayedResult,
    ] of [
      [2, 'rsv_pinned_adapted', 'success', adapted, success, success],
      [3, 'rsv_pinned_unsupported', 'failure', recorded, success, unsupported],
      [
        4,
        'rsv_pinned_mapping_failure',
        'failure',
        recorded,
        mappingFailure,
        mappingFailure,
      ],
    ] as const) {
      const position = {
        parentCommandId: parent.id,
        operationIndex: serviceIndex - 2,
      };
      const enqueueIndex = serviceIndex - 1;
      await runInDurableObject(chain, ({ db, schema }) => {
        db.insert(schema.externalInvocationProgress)
          .values({
            serviceVersion: 2,
            lastEnqueueIndex: enqueueIndex,
            acknowledgedEnqueueIndex: 0,
          })
          .onConflictDoUpdate({
            target: schema.externalInvocationProgress.serviceVersion,
            set: { lastEnqueueIndex: enqueueIndex },
          })
          .run();
        const pending = {
          ...position,
          externalContractName: 'probeReservationWork',
          externalContractVersion: 2,
          serviceVersion: 2,
          enqueueIndex,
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
      await runInDurableObject(chain, instance => instance.onAlarm());
      const result = await vi.waitFor(async () => {
        const command = await Effect.runPromise(
          readRpcEnvelope(
            await newerHistory.getEvaluatedCommand({ serviceIndex }),
          ),
        );
        expect(command).toMatchObject({
          externalOrigin: position,
          ...callback,
          serviceVersion: 2,
          payload: sourceResult === mappingFailure ? null : expect.any(String),
          outcome: sourceResult,
        });
        return command;
      }, window);
      if (!result) expect.fail('Expected the source continuation');
      await expect
        .poll(() => olderHistory.getEvaluatedCommand({ serviceIndex }), window)
        .toMatchObject({
          result: {
            success: {
              externalOrigin: position,
              ...callback,
              payload: result.payload,
              operations: [],
              outcome: {
                ...replayedResult,
                finalizedAt: result.outcome.finalizedAt,
              },
            },
          },
        });
    }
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
      const command = {
        ...v2,
        kind: 'actor',
        actorName: 'system',
        actorVersion: reservationsSystemVersion,
        origin: 'system',
        commandName,
        contractVersion: 2,
        payload: '{}',
      } as const;
      const admission = await chain.admitDirectCommand({ command });
      expect(admission.result).toMatchObject({ success: { serviceIndex } });
      expect(
        (await chain.executeCommandsThrough(serviceIndex)).result._tag,
      ).toBe('Success');
      expect(
        (await newer.readEvaluatedCommand({ serviceIndex })).result,
      ).toMatchObject({
        success: { outcome: success },
      });
      await expect
        .poll(() => olderHistory.getEvaluatedCommand({ serviceIndex }), window)
        .toMatchObject({
          result: {
            success: {
              ...command,
              operations: [],
              outcome: unsupported,
            },
          },
        });
    }
    // 3. Both releases must advance through the next supported command.
    const next = await chain.admitDirectCommand({
      command: {
        ...v2,
        kind: 'actor',
        actorName: 'system',
        actorVersion: reservationsSystemVersion,
        origin: 'system',
        commandName: 'createReservation',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_pinned_next',
          expiresAt: 5,
        }),
      },
    });
    expect(next.result).toMatchObject({
      success: { serviceIndex: 7, serviceVersion: 2 },
    });
    for (const [repo, history] of [
      [older, olderHistory],
      [newer, newerHistory],
    ] as const) {
      await expect
        .poll(() => history.getInputCheckpoint(), window)
        .toMatchObject({ result: { success: { serviceIndex: 7 } } });
      expect(await getMaterialization(repo)).toMatchObject({
        head: [{ serviceIndex: 7 }],
        resources: [
          { id: 'rsv_pinned_original', expiresAt: 1 },
          { id: 'rsv_pinned_next', expiresAt: 5 },
        ],
      });
    }
    expect(await readProviderCalls()).toEqual(providerCalls);
  },
  20_000,
);
