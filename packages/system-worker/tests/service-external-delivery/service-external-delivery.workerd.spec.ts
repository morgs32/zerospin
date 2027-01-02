import {
  ExternalOperationPositionSchema,
  ServiceNodePushSchema,
} from '@zerospin/core/contracts/CommandSchema';
import { ExternalOutcomeSchema } from '@zerospin/core/contracts/ExternalOutcomeSchema';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import type { IReleaseApiGatewayRpc } from '@zerospin/core/systemApi/IReleaseApiGatewayRpc';
import type { ISystemGatewayRpc } from '@zerospin/core/systemApi/ISystemGatewayRpc';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import type { ServiceVersionRepo } from '@zerospin/owner-release-worker/ServiceVersionRepo/ServiceVersionRepo';
import { makeSystemApi } from '@zerospin/sdk/server';
import { advanceDispositionChainHash } from '@zerospin/system-worker/serviceDispositionChainHash/serviceDispositionChainHash';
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
import {
  configureServingSystemSpec,
  listPinnedOwnerReleases,
  readExecutingSystemSpec,
} from '../../src/workerConfiguration/workerConfiguration.ts';
import { activateReleaseRetirements } from '../activateReleaseRetirements.ts';
import { reservationV1 } from '../declarations/models/reservationV1.ts';
import { testIn } from '../workerdProject.ts';

import type {
  ExternalDeliveryControls,
  ExternalDeliveryRepo,
} from './externalDeliveryTestWorkers.ts';
import { finishReservedProbeV1 } from './finishReservedProbeV1.ts';
import { finishReservedUserV1 } from './finishReservedUserV1.ts';
import { reservationSettlementV1 } from './reservationSettlementV1.ts';
import { pinnedOlderConfig, system } from './system.ts';

const it = testIn('service-external-delivery');
const testDisconnect = testIn('service-external-delivery-disconnect');
const testPinnedReleases = testIn('service-external-delivery-pinned');
const testPinnedBranch = testIn('service-external-delivery-pinned-branch');

const operationPosition = Schema.decodeUnknownSync(
  ExternalOperationPositionSchema,
);

declare global {
  namespace Cloudflare {
    interface Env {
      EXTERNAL_DELIVERY_V1_CONTROL: Service<ExternalDeliveryControls>;
      EXTERNAL_DELIVERY_V2_CONTROL: Service<ExternalDeliveryControls>;
      EXTERNAL_DELIVERY_V1_REPO: DurableObjectNamespace<ExternalDeliveryRepo>;
      PINNED_NEWER_SERVICE_REPO: DurableObjectNamespace<ServiceVersionRepo>;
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
  origin: 'direct',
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
const readCommand = async (serviceIndex: number) => {
  const command = await Effect.runPromise(
    readRpcEnvelope(await source().getServiceCommand({ serviceIndex })),
  );
  if (command?.origin === 'subscription') {
    expect.fail('Expected a Service original');
  }
  return command;
};
const readFrozenInput = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ payload: Schema.Json, outcome: ExternalOutcomeSchema }),
  ),
  { onExcessProperty: 'error' },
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
const holdChildOutcome = sql`CREATE TRIGGER hold_child_outcome BEFORE UPDATE OF disposition ON commands WHEN OLD.serviceIndex = 2 BEGIN SELECT RAISE(ABORT, 'hold-child-outcome'); END`;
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

const readSettlements = async (
  repo: Pick<IServiceVersionRepo, 'getRepoTableRows'>,
) =>
  (await getRepoRows(repo, getTableName(reservationSettlementV1.drizzleSchema)))
    .map(({ id, commandId, value }) => ({ id, commandId, value }))
    .sort((left, right) => String(left.id).localeCompare(String(right.id)));

function selectPinnedSpec(spec: ReturnType<typeof makeSystemSpec>) {
  env.ZEROSPIN_SYSTEM_SPEC_HASH = spec.hash;
  configureServingSystemSpec(
    JSON.stringify({ spec, ownerReleases: listPinnedOwnerReleases() }),
  );
}

beforeEach(async () => {
  await reset();
  await resetControls();
  if (!env.PINNED_OLDER_SERVICE_REPO) await initializeFixture();
});

async function initializeFixture() {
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
}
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
        origin: 'direct',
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
      origin: 'direct',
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
          reservationId: 'rsv_initial',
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
    if (!first) expect.fail('Missing the first external assignment');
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
      .toMatchObject({
        sourceIndex: first.parentServiceIndex,
        operationIndex: position.operationIndex,
        outcome: null,
      });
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
    // 3. Keep the registration live as the next parent records external work.
    const nextParent = await source().admitDirectCommand({
      command: {
        ...reservationWork,
        payload: JSON.stringify({
          reservationId: 'rsv_next',
          mode: 'noop',
          expiresAt: 1,
        }),
      },
    });
    expect(nextParent.result).toMatchObject({ success: { serviceIndex: 3 } });
    await runInDurableObject(source(), ({ db }) => {
      db.run(releaseChildOutcome);
    });
    await expect
      .poll(readOutbox, window)
      .toMatchObject([{ parentServiceIndex: 3, enqueueIndex: 2 }]);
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
    .poll(() => readCommand(4), window)
    .toMatchObject({ outcome: { _tag: 'Success' } });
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

it('finishes an admitted external Service API read after both exact releases close', async () => {
  const usersRelease = { serviceName: 'users', serviceVersion: 1 };
  const releases = [release, usersRelease];
  const usersChain = env.SERVICE_CHAIN.getByName(
    `sc_${fixture.systemId}/users`,
  );
  const reservationId = 'rsv_retiring_read';
  const userId = 'usr_retiring_read';
  const query = { userId, aggregateId: reservationId };
  const created = await usersChain.executeDirectCommand({
    command: {
      ...usersRelease,
      origin: 'direct',
      commandName: 'createUser',
      contractVersion: 1,
      payload: JSON.stringify({ ...query, username: 'juniper' }),
    },
  });
  expect(created.result).toMatchObject({ success: { _tag: 'Success' } });
  const response = await SELF.fetch('https://instance.test', {
    headers: { Upgrade: 'websocket' },
  });
  const socket = response.webSocket;
  if (!socket) throw new Error('Expected the administrative RPC WebSocket');
  socket.accept();
  using gateway = newWebSocketRpcSession<IReleaseApiGatewayRpc>(socket);
  using usersApi = await gateway.getServiceApi({
    ...usersRelease,
    zerospinSecretKey: 'sk_dev',
  });
  expect(await usersApi.findUsername!(query)).toEqual({
    _tag: 'Success',
    success: 'juniper',
  });

  await env.PINNED_PROVIDER.put('control/' + reservationId, 'held');
  const command = {
    ...release,
    origin: 'direct',
    commandName: 'requestReservationUsername',
    contractVersion: 1,
    payload: JSON.stringify({ reservationId, userId }),
  } as const;
  try {
    const parent = await source().admitDirectCommand({ command });
    if (parent.result._tag === 'Failure')
      expect.fail(parent.result.failure.code);
    const parentCommandId = parent.result.success.id;
    await expect.poll(readProviderCalls, window).toHaveLength(1);
    expect(await readCommand(2)).toBeNull();

    const activated = await activateReleaseRetirements(releases);
    if (activated._tag === 'Failure') expect.fail(activated.failure.code);
    expect((await catalog().retireReleases(releases)).result).toMatchObject({
      success: { status: 'retiring', releases },
    });
    await expect(usersApi.findUsername!(query)).rejects.toThrow(
      'owner-release-retired',
    );
    expect(
      (await source().admitDirectCommand({ command })).result,
    ).toMatchObject({
      failure: { code: 'owner-release-retired' },
    });

    const [pending] = await getRepoRows(await getRepo(), 'externalInvocations');
    if (!pending) expect.fail('Expected a claimed assignment');
    const position = operationPosition({
      parentCommandId,
      operationIndex: pending.operationIndex,
    });
    for (const mismatch of [
      { operationIndex: position.operationIndex + 1 },
      { alias: 'undeclared' },
      { externalContractVersion: 2 },
    ]) {
      const request = await catalog().registerReleaseUse({
        release: usersRelease,
        repoType: 'ServiceVersionRepo',
        repoName: `svr_${fixture.systemId}/users/1`,
        durableObjectId: crypto.randomUUID(),
        registrationId: crypto.randomUUID(),
        externalInvocation: {
          ...position,
          source: release,
          externalContractName: 'probeReservationWork',
          externalContractVersion: 1,
          alias: 'users',
          method: 'findUsername',
          ...mismatch,
        },
      });
      expect(request.result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'external-invocation-read-not-granted' },
      });
    }
  } finally {
    await env.PINNED_PROVIDER.put('release/' + reservationId, 'ready');
  }

  await expect
    .poll(() => readCommand(2), window)
    .toMatchObject({
      commandName: 'completeReservationProbe',
      origin: 'continuation',
      sourceIndex: 1,
      outcome: { _tag: 'Success' },
    });
  expect(readFrozenInput((await readCommand(2))?.payload)).toMatchObject({
    outcome: { _tag: 'Success', success: 'juniper' },
  });
  await expect
    .poll(async () => (await catalog().retireReleases(releases)).result, window)
    .toMatchObject({ success: { status: 'retired', releases } });
});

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
      origin: 'direct',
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
          origin: 'direct',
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
        sourceIndex: next.assignment.parentServiceIndex,
        operationIndex: next.assignment.operationIndex,
        commandName: 'completeReservationProbe',
        outcome: { _tag: 'Success' },
      });
      expect(readFrozenInput((await readCommand(3))?.payload)).toEqual({
        payload: { ...second, mode: 'success' },
        outcome: {
          _tag: 'Success',
          success: 'rowan',
          recordedAt: expect.any(Date),
        },
      });
      const deadline = await control.readInvocationAlarm();
      if (deadline === null) expect.fail('Expected a pending recovery alarm');
      const lateWake = deadline + 45_000;
      await control.runInvocationAlarm(lateWake);
      expect(await control.readInvocationAlarm()).toBeGreaterThan(lateWake);
      expect(await control.getInspectionCount(position)).toBe(afterDisconnect);
      const running = {
        step: 'running',
        enqueueIndex: 1,
        ...position,
      };
      const retired = (await catalog().reconcileReleaseUse(release)).result;
      expect(retired).toMatchObject({
        success: expect.arrayContaining([
          expect.objectContaining({
            ...chainRegistration(),
            work: expect.arrayContaining([expect.objectContaining(running)]),
          }),
        ]),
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
        sourceIndex: assignment.parentServiceIndex,
        operationIndex: assignment.operationIndex,
        commandName: 'completeReservationProbe',
        outcome: { _tag: 'Success' },
      });
    expect(readFrozenInput((await readCommand(4))?.payload)).toEqual({
      payload: { ...first, mode: 'success' },
      outcome: {
        _tag: 'Success',
        success: 'juniper',
        recordedAt: expect.any(Date),
      },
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
  20_000,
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
    if (!pending) expect.fail('Missing the pending external assignment');
    await expect
      .poll(() => readCommand(2), window)
      .toMatchObject({
        sourceIndex: pending.parentServiceIndex,
        operationIndex: pending.operationIndex,
        ...release,
        commandName: 'completeReservationProbe',
      });
    expect(readFrozenInput((await readCommand(2))?.payload)).toMatchObject({
      payload: {
        reservationId: 'rsv_before_ack',
        mode: 'invalid-response',
        userId: null,
      },
      outcome: {
        _tag: 'Failure',
        failure: { code: 'external-request-failed' },
        recordedAt: expect.any(Date),
      },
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
        origin: 'direct',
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
  await env.PINNED_PROVIDER.put('control/' + reservationId, 'idempotent');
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
  const effectKey = 'reservation/' + reservationId;
  const firstEffect = await env.PINNED_PROVIDER.head(effectKey);
  expect(firstEffect?.customMetadata?.attempt).toEqual(
    expect.stringMatching(/^provider\/rsv_repeat_write\/1\//),
  );
  await control.setInvocationFault('submission');
  await control.runInvocationAlarm();
  await expect
    .poll(errors, window)
    .toContainEqual(expect.stringContaining('fixture-invocation-submission'));
  expect(await rows()).toMatchObject([
    { status: 'observed', submission: null },
  ]);
  const [observation] = await rows();
  if (!observation) expect.fail('Missing saved provider outcome');
  const savedOutcome = Schema.decodeUnknownSync(
    Schema.fromJsonString(ExternalOutcomeSchema),
  )(observation.externalOutcome);
  expect(savedOutcome).toEqual({
    _tag: 'Success',
    success: null,
    recordedAt: expect.any(Date),
  });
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
  const effect = await env.PINNED_PROVIDER.get(effectKey);
  expect(effect?.customMetadata).toEqual(firstEffect?.customMetadata);
  expect(calls).toContain(firstEffect?.customMetadata?.attempt);
  expect(await effect?.json()).toEqual(payload);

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
  });
  expect(await readCommand(2)).toBeNull();
  const frozen = admissions.mock.calls[0]![0];
  expect(readFrozenInput(frozen.command.payload)).toEqual({
    payload: { ...payload, userId: null },
    outcome: savedOutcome,
  });
  const forged = await runInDurableObject(source(), instance =>
    admit.call(instance, {
      ...frozen,
      command: {
        ...frozen.command,
        payload: JSON.stringify({
          payload: { ...payload, userId: 'usr_other' },
          outcome: savedOutcome,
        }),
      },
    }),
  );
  expect(forged.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'external-continuation-assignment-mismatch' },
  });
  expect(await readCommand(2)).toBeNull();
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
    sourceIndex: frozen.parentServiceIndex,
    operationIndex: write.operationIndex,
    id: expect.stringMatching(/^cmd_reservations_/),
    serviceIndex: 2,
    payload: frozen.command.payload,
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
  expect(await readCommand(2)).toMatchObject({
    id: admitted?.id,
    serviceIndex: 2,
    sourceIndex: frozen.parentServiceIndex,
    operationIndex: write.operationIndex,
    payload: frozen.command.payload,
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
      origin: 'continuation',
      ...release,
      commandName: 'completeReservationProbe',
      contractVersion: 1,
      payload: JSON.stringify({
        payload: { reservationId, mode: 'held', userId: null },
        outcome: {
          _tag: 'Success',
          success: null,
          recordedAt: '2026-10-22T12:00:00.000Z',
        },
      }),
    } as const;
    const competing = {
      ...position,
      parentServiceIndex: 1,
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
      sourceIndex: competing.parentServiceIndex,
      operationIndex: position.operationIndex,
    });
    const submission = {
      parentServiceIndex: 1,
      command: {
        ...competingCommand,
        payload: expect.any(String),
      },
    };
    const invocation = { status: 'conflict', conflict, submission };
    await expect
      .poll(() => repo.inspectInvocation(position), window)
      .toMatchObject({ result: { success: { invocation } } });
    const inspection = await Effect.runPromise(
      readRpcEnvelope(await repo.inspectInvocation(position)),
    );
    const frozen = inspection.invocation?.submission?.command.payload;
    expect(frozen).not.toEqual(competingCommand.payload);
    expect(readFrozenInput(frozen)).toEqual({
      payload: { reservationId, mode: 'held', userId: null },
      outcome: { _tag: 'Success', success: null, recordedAt: expect.any(Date) },
    });
    expect(await readCommand(3)).toBeNull();
  } finally {
    await env.PINNED_PROVIDER.put('release/rsv_conflict', 'ready');
    // 2. The sibling can finish while the conflict still blocks retirement.
    await env.PINNED_PROVIDER.put('release/rsv_sibling', 'ready');
  }
  await expect
    .poll(() => readCommand(3), window)
    .toMatchObject({
      outcome: { _tag: 'Success' },
    });
  expect(readFrozenInput((await readCommand(3))?.payload)).toEqual({
    payload: { reservationId: 'rsv_sibling', mode: 'held', userId: null },
    outcome: { _tag: 'Success', success: null, recordedAt: expect.any(Date) },
  });
  await expect
    .poll(rows, window)
    .toMatchObject([{ status: 'conflict', submission: expect.any(String) }]);
  const retained = await rows();
  expect(operationPosition(retained[0])).toEqual(position);
  const retired = await catalog().reconcileReleaseUse(release);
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
    success: [{ ...chainRegistration(), work: [blocked] }],
  });
  await getRepoControl().runInvocationAlarm();
  expect(await rows()).toEqual(retained);
  expect(await readProviderCalls()).toHaveLength(2);
}, 15_000);

// 1. Hold the admitted child. 2. Compare retries before and after retirement.
it('retries the frozen input against published history after reservations@1 retires', async () => {
  const chain = source();
  const parentCommand = {
    ...reservationWork,
    payload: JSON.stringify({
      reservationId: 'rsv_publish',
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
      payload: expect.any(String),
      outcome: null,
    });
  const child = await readCommand(2);
  if (
    child?.origin !== 'continuation' ||
    'declaration' in child ||
    child.payload === null
  ) {
    expect.fail('Expected an external continuation');
  }
  const {
    serviceIndex,
    outcome: _outcome,
    id,
    sourceIndex,
    operationIndex,
    ...command
  } = child;
  if (parent.result._tag !== 'Success') {
    expect.fail('Missing parent assignment');
  }
  const position = {
    parentCommandId: parent.result.success.id,
    operationIndex,
  };
  expect(sourceIndex).toBe(1);
  expect(id).not.toBe(position.parentCommandId);
  expect(child).not.toHaveProperty('parentCommandId');
  const frozen = readFrozenInput(command.payload);
  expect(frozen).toEqual({
    payload: { reservationId: 'rsv_publish', mode: 'success', userId: null },
    outcome: { _tag: 'Success', success: null, recordedAt: expect.any(Date) },
  });
  expect(command).not.toHaveProperty('actorAccess');
  const submission = { ...position, parentServiceIndex: sourceIndex, command };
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
      await expect
        .poll(async () => {
          const rows = await getRepoRows(archive, 'commands');
          return rows.find(item => item.serviceIndex === serviceIndex);
        }, window)
        .toMatchObject({
          ...command,
          id,
          sourceIndex,
          operationIndex,
          serviceIndex,
          disposition: 'Success',
          result: expect.any(String),
          finalizedAt: expect.any(Number),
        });
      const v2 = { ...fixture, serviceVersion: 2 };
      const history = await Effect.runPromise(
        getServiceVersionChain({ key: v2 }),
      );
      const repo = await Effect.runPromise(getServiceVersionRepo({ key: v2 }));
      await expect
        .poll(() => history.getEvaluatedCommand({ serviceIndex }), window)
        .toMatchObject({
          result: {
            success: {
              id,
              serviceIndex,
              sourceIndex,
              operationIndex,
              payload: command.payload,
              outcome: { _tag: 'Success' },
              operations: [
                { operationName: 'create', resourceId: 'rsv_publish' },
              ],
            },
          },
        });
      expect(await getMaterialization(repo)).toMatchObject({
        resources: [{ id: 'rsv_publish', expiresAt: 1 }],
        head: [{ serviceIndex }],
      });
      expect((await activateReleaseRetirements([release]))._tag).toBe(
        'Success',
      );
      await expect
        .poll(() => catalog().retireReleases([release]), window)
        .toMatchObject({
          result: {
            _tag: 'Success',
            success: { status: 'retired', releases: [release] },
          },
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
    const differentOutcome = JSON.stringify({
      ...frozen,
      outcome: { ...frozen.outcome, recordedAt: '2026-10-22T12:00:00.000Z' },
    });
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
      ['outcome', {}, { payload: differentOutcome }],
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
    reservations.performReservationWork({
      reservationId: 'rsv_foreground',
      expiresAt: 45,
      mode: 'success',
    }),
  );
  try {
    await expect
      .poll(readOutbox, window)
      .toMatchObject([{ parentServiceIndex: 1, enqueueIndex: 2 }]);
    const [pending] = await readOutbox();
    if (!pending) expect.fail('Missing the pending external assignment');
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
      sourceIndex: pending.parentServiceIndex,
      operationIndex: position.operationIndex,
      outcome: {
        _tag: 'Failure',
        failure: { code: 'operation-row-not-found' },
      },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    await control.holdEnqueue(null);
    await Effect.runPromise(Fiber.interrupt(caller));
  }
});

// 1. Hold the original read and the second enqueue. 2. Compare outcomes. 3. Replay the saved input.
it('waits through published children and returns the parent outcome when one continuation fails', async () => {
  const control = getRepoControl();
  await control.holdEnqueue(2);
  await env.PINNED_PROVIDER.put('hold-original', '');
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
  let finished = false;
  const foreground = Effect.runPromise(
    reservations.performReservationWork({
      reservationId: 'rsv_foreground',
      expiresAt: 45,
      mode: 'success',
    }),
  ).finally(() => {
    finished = true;
  });
  try {
    await expect
      .poll(() => env.PINNED_PROVIDER.head('reading-original'), window)
      .not.toBeNull();
    expect(finished).toBe(false);
    await env.PINNED_PROVIDER.delete('hold-original');
    await expect.poll(readCompactedThrough, window).toBe(2);
    const [pending] = await readOutbox();
    expect(pending).toMatchObject({ parentServiceIndex: 1, enqueueIndex: 2 });
    await expect
      .poll(
        () => control.getInspectionCount(operationPosition(pending)),
        window,
      )
      .toBeGreaterThan(0);
    expect(await readCommand(3)).toBeNull();
    expect(finished).toBe(false);
  } finally {
    await env.PINNED_PROVIDER.delete('hold-original');
    await control.holdEnqueue(null);
  }
  const outcome = await foreground;
  await expect.poll(readCompactedThrough, window).toBe(3);

  // 2. Both children belong to the same original command.
  const parent = await readCommand(1);
  expect(parent?.outcome).toMatchObject({ _tag: 'Success' });
  expect(outcome).toEqual(parent?.outcome);
  expect(fetch).toHaveBeenCalledTimes(1);
  const observation = await readCommand(2);
  const child = await readCommand(3);
  if (!parent || !observation || !child) {
    expect.fail('Missing external continuation');
  }
  const recorded = { parentCommandId: parent.id, operationIndex: 1 };
  const probe = { parentCommandId: parent.id, operationIndex: 3 };
  expect(observation).toMatchObject({
    sourceIndex: parent.serviceIndex,
    operationIndex: recorded.operationIndex,
    outcome: { _tag: 'Success' },
  });
  expect(await control.getInspectionCount(recorded)).toBeGreaterThan(0);
  expect(await control.getInspectionCount(probe)).toBeGreaterThan(0);
  expect(child).toMatchObject({
    origin: 'continuation',
    sourceIndex: parent.serviceIndex,
    operationIndex: probe.operationIndex,
    commandName: 'finishFailingProbe',
    outcome: {
      _tag: 'Failure',
      failure: { code: 'operation-row-not-found' },
    },
  });
  expect(readFrozenInput(child.payload)).toEqual({
    payload: { reservationId: 'rsv_foreground_child' },
    outcome: {
      _tag: 'Success',
      success: 'received',
      recordedAt: expect.any(Date),
    },
  });

  // Published originals answer Chain reads without activating the emitting Repo.
  for (const command of [observation, child]) {
    expect(
      (await source().executeCommand({ serviceIndex: command.serviceIndex }))
        .result,
    ).toMatchObject({ success: command });
  }

  // 3. V2 removed the probe from its extension but retained the private implementation.
  expect(system.services.reservations.releases[2].external).not.toHaveProperty(
    'failingProbe',
  );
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

it('records a provider failure in the private continuation and replays its local write', async () => {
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
    actorName: 'operator',
    actorVersion: 1,
    claims: { identity: { userId: 'one' } },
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
    readRpcEnvelope(await source().executeCommand({ serviceIndex: 1 })),
  );
  const external = parent.operations[1];
  if (external?.operationName !== 'external') {
    expect.fail('Expected an authored external operation');
  }
  const child = await readCommand(2);
  expect(child).toMatchObject({
    ...release,
    origin: 'continuation',
    commandName: 'recordReservationObservation',
    serviceIndex: 2,
    id: expect.stringMatching(/^cmd_reservations_/),
    contractVersion: 1,
    sourceIndex: parent.serviceIndex,
    operationIndex: external.operationIndex,
    outcome: {
      _tag: 'Success',
      success: null,
      finalizedAt: expect.any(Date),
    },
  });
  expect(child?.id).not.toBe(parent.id);
  expect(child).not.toHaveProperty('parentCommandId');
  expect(child).not.toHaveProperty('claims');
  expect(child).not.toHaveProperty('actorAccess');
  const frozen = readFrozenInput(child?.payload);
  expect(frozen).toMatchObject({
    payload: { reservationId },
    outcome: {
      _tag: 'Failure',
      failure: {
        _tag: 'ExternalRequestFailure',
        code: 'external-request-failed',
      },
      recordedAt: expect.any(Date),
    },
  });
  expect(await provider.getReservationWorkRequests()).toEqual([reservationId]);
  expect((await source().executeCommandsThrough(2)).result._tag).toBe(
    'Success',
  );
  await expect
    .poll(() => history.getEvaluatedCommand({ serviceIndex: 2 }), window)
    .toMatchObject({
      result: {
        success: {
          ...child,
          operations: [{ operationName: 'update', resourceId: reservationId }],
        },
      },
    });
  expect(await readCommand(2)).toEqual(child);
  expect(await getMaterialization(repo)).toMatchObject({
    resources: [{ id: reservationId, expiresAt: 0 }],
    head: [{ serviceIndex: 2 }],
  });
  const key = { ...fixture, serviceVersion: 2 };
  const replay = await Effect.runPromise(getServiceVersionChain({ key }));
  const receivingRepo = await Effect.runPromise(getServiceVersionRepo({ key }));
  await expect
    .poll(() => replay.getEvaluatedCommand({ serviceIndex: 2 }), window)
    .toMatchObject({
      result: {
        _tag: 'Success',
        success: {
          ...child,
          operations: [{ operationName: 'update', resourceId: reservationId }],
        },
      },
    });
  expect(await getMaterialization(receivingRepo)).toMatchObject({
    resources: [{ id: reservationId, expiresAt: 0 }],
    head: [{ serviceIndex: 2 }],
  });
  await expect.poll(readOutbox, window).toEqual([]);
  expect(await provider.getReservationWorkRequests()).toEqual([reservationId]);
  expect(
    await env.EXTERNAL_DELIVERY_V2_CONTROL.getReservationWorkRequests(),
  ).toEqual([]);
}, 20_000);

// 1. Interrupt replay. 2. Compare release outcomes. 3. Verify both checkpoints.
testPinnedReleases(
  'replays source-validated continuations across independently pinned Service releases',
  async () => {
    await initializeFixture();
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
        origin: 'direct',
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
    const success = { _tag: 'Success' };
    const unsupported = {
      _tag: 'Failure',
      failure: { code: 'service-contract-unsupported' },
    } as const;
    for (const [
      parentIndex,
      reservationId,
      expiresAt,
      mode,
      providerOutcome,
    ] of [
      [
        2,
        'rsv_pinned_success',
        1,
        'success',
        {
          _tag: 'Success',
          success: { providerVersion: 2, reservationId: 'rsv_pinned_success' },
        },
      ],
      [
        4,
        'rsv_pinned_failure',
        0,
        'failure',
        { _tag: 'Failure', failure: { code: 'external-request-failed' } },
      ],
    ] as const) {
      const completed = await chain.executeDirectCommand({
        command: {
          ...reservationWork,
          ...v2,

          payload: JSON.stringify({ reservationId, mode: 'noop', expiresAt }),
        },
      });
      expect(completed.result).toMatchObject({ success });
      const parent = await readCommand(parentIndex);
      if (!parent) expect.fail('Expected the pinned parent');
      const serviceIndex = parentIndex + 1;
      const result = await vi.waitFor(async () => {
        const command = await Effect.runPromise(
          readRpcEnvelope(
            await newerHistory.getEvaluatedCommand({ serviceIndex }),
          ),
        );
        expect(command).toMatchObject({
          sourceIndex: parent.serviceIndex,
          operationIndex: 0,
          commandName: 'completePinnedProbe',
          contractVersion: 1,
          serviceVersion: 2,
          serviceIndex,
          outcome: success,
          operations: [expect.any(Object)],
        });
        return command;
      }, window);
      if (!result) expect.fail('Expected the source continuation');
      expect(readFrozenInput(result.payload)).toMatchObject({
        payload: { reservationId, mode },
        outcome: { ...providerOutcome, recordedAt: expect.any(Date) },
      });
      const { previous, replay } = await vi.waitFor(async () => {
        const previous = await Effect.runPromise(
          readRpcEnvelope(
            await olderHistory.getEvaluatedCommand({
              serviceIndex: parentIndex,
            }),
          ),
        );
        const replay = await Effect.runPromise(
          readRpcEnvelope(
            await olderHistory.getEvaluatedCommand({ serviceIndex }),
          ),
        );
        if (!previous || !replay) {
          expect.fail('Expected both positions on the receiving release');
        }
        return { previous, replay };
      }, window);
      expect(replay).toMatchObject({
        ...result,
        operations: [],
        outcome: {
          ...unsupported,
          finalizedAt: result.outcome.finalizedAt,
        },
        dispositionChainHash: advanceDispositionChainHash({
          previousDispositionChainHash: previous.dispositionChainHash,
          serviceIndex,
          commandId: result.id,
          outcome: replay.outcome,
        }),
      });
    }
    const providerCalls = await readProviderCalls();
    expect(providerCalls).toEqual([
      expect.stringMatching(/^provider\/rsv_pinned_failure\/2\//),
      expect.stringMatching(/^provider\/rsv_pinned_success\/2\//),
    ]);

    for (const [serviceIndex, commandName] of [
      [6, 'recordFailedProbe'],
      [7, 'failingProbe'],
    ] as const) {
      const command = {
        ...v2,
        origin: 'direct',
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
        origin: 'direct',
        commandName: 'createReservation',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_pinned_next',
          expiresAt: 5,
        }),
      },
    });
    expect(next.result).toMatchObject({
      success: { serviceIndex: 8, serviceVersion: 2 },
    });
    for (const [repo, history] of [
      [older, olderHistory],
      [newer, newerHistory],
    ] as const) {
      await expect
        .poll(() => history.getInputCheckpoint(), window)
        .toMatchObject({ result: { success: { serviceIndex: 8 } } });
      const { head, resources } = await getMaterialization(repo);
      expect(head).toMatchObject([{ serviceIndex: 8 }]);
      const expected = [
        { id: 'rsv_pinned_original', expiresAt: 1 },
        { id: 'rsv_pinned_next', expiresAt: 5 },
      ];
      if (repo === newer) {
        expected.push(
          { id: 'rsv_pinned_success', expiresAt: 200 },
          { id: 'rsv_pinned_failure', expiresAt: 0 },
        );
      }
      expect(resources).toHaveLength(expected.length);
      expect(resources).toEqual(
        expect.arrayContaining(
          expected.map(row => expect.objectContaining(row)),
        ),
      );
    }
    expect(await readProviderCalls()).toEqual(providerCalls);
  },
  20_000,
);

testPinnedReleases(
  'cold rebuilds finalized Service history after both continuation declarations are withdrawn',
  async () => {
    using alarm = vi
      .spyOn(ServiceChain.prototype, 'onAlarm')
      .mockResolvedValue(undefined);
    using userAdmissions = vi.spyOn(
      ServiceChain.prototype,
      'admitFromServiceChain',
    );
    const chain = source();
    const systemRepo = catalog();
    const older = makeSystemSpec({ system: pinnedOlderConfig().system });
    const current = readExecutingSystemSpec();
    const v2 = { ...release, serviceVersion: 2 } as const;
    const blockedSource = 'replay-source-unavailable';
    const blockedOriginals = 'pause-service-originals';
    const olderRepo = env.PINNED_OLDER_SERVICE_REPO.getByName(
      `svr_${fixture.systemId}/reservations/1`,
    );
    const newerRepo = env.PINNED_NEWER_SERVICE_REPO.getByName(
      `svr_${fixture.systemId}/reservations/2`,
    );
    const newerHistory = env.PINNED_NEWER_SERVICE_VERSION_CHAIN.getByName(
      `svc_${fixture.systemId}/reservations/2`,
    );
    const usersChain = env.SERVICE_CHAIN.getByName(
      `sc_${fixture.systemId}/users`,
    );
    const parentCommand = {
      ...reservationWork,
      commandName: 'dispatchReservationProbe',
      payload: JSON.stringify({ reservationId: 'rsv_withdrawn' }),
    } as const;
    const success = { _tag: 'Success' };

    try {
      // Finalize the original parent and both children with V1 alone enrolled.
      selectPinnedSpec(older);
      expect(
        (await systemRepo.registerSystemSpec({ spec: older })).result,
      ).toMatchObject(success);
      expect((await systemRepo.initialize()).result).toMatchObject(success);

      const admitted = await chain.admitDirectCommand({
        command: parentCommand,
      });
      expect(admitted.result).toMatchObject({ success: { serviceIndex: 1 } });
      expect((await chain.executeCommandsThrough(1)).result).toMatchObject(
        success,
      );
      const parent = await readCommand(1);
      expect(parent).toMatchObject({ ...parentCommand, outcome: success });

      alarm.mockRestore();
      await chain.onAlarm();
      await expect
        .poll(() => readCommand(3), window)
        .toMatchObject({
          outcome: success,
        });
      const children = await Promise.all([readCommand(2), readCommand(3)]);
      const commandChild = children.find(
        child => child?.origin === 'continuation' && 'declaration' in child,
      );
      const externalChild = children.find(
        child => child?.origin === 'continuation' && !('declaration' in child),
      );
      if (!commandChild || !externalChild) {
        expect.fail('Expected both admitted V1 continuations');
      }
      for (const [child, commandName, operationIndex] of [
        [commandChild, 'finishReservedUser', 0],
        [externalChild, 'finishReservedProbe', 1],
      ] as const) {
        expect(child).toMatchObject({
          ...release,
          commandName,
          contractVersion: 1,
          origin: 'continuation',
          sourceIndex: 1,
          operationIndex,
          outcome: success,
        });
        expect(child).not.toHaveProperty('parentCommandId');
      }
      expect(
        [commandChild.serviceIndex, externalChild.serviceIndex].sort(),
      ).toEqual([2, 3]);
      expect(
        Schema.decodeUnknownSync(finishReservedUserV1.continuationCodec)(
          commandChild.payload,
        ),
      ).toEqual({
        payload: {
          userId: 'usr_rsv_withdrawn',
          aggregateId: 'rsv_withdrawn',
          username: 'juniper',
        },
        outcome: {
          _tag: 'Success',
          success: 'JUNIPER',
          finalizedAt: expect.any(Date),
        },
      });
      expect(
        Schema.decodeUnknownSync(finishReservedProbeV1.continuationCodec)(
          externalChild.payload,
        ),
      ).toEqual({
        payload: { reservationId: 'rsv_withdrawn' },
        outcome: { _tag: 'Success', success: 41, recordedAt: expect.any(Date) },
      });
      const expectedRows = [
        {
          id: 'rst_command_rsv_withdrawn',
          commandId: commandChild.id,
          value: 'juniper:JUNIPER',
        },
        {
          id: 'rst_external_rsv_withdrawn',
          commandId: externalChild.id,
          value: '41 on reservations@1',
        },
      ];
      expect(await readSettlements(olderRepo)).toEqual(expectedRows);
      const usersCommand = await usersChain.getServiceCommand({
        serviceIndex: 1,
      });
      expect(usersCommand.result).toMatchObject({
        success: { commandName: 'createUser', outcome: success },
      });
      const providerCalls = await readProviderCalls();
      expect(providerCalls).toEqual([
        expect.stringMatching(/^provider\/rsv_withdrawn\/1\//),
      ]);
      expect(userAdmissions).toHaveBeenCalledTimes(1);
      expect(await readCommand(4)).toBeNull();
      expect(
        await runInDurableObject(chain, ({ db, schema }) =>
          db
            .select({ serviceVersion: schema.replaySubscribers.serviceVersion })
            .from(schema.replaySubscribers)
            .all(),
        ),
      ).toEqual([{ serviceVersion: 1 }]);

      // Catalog registration can activate V2, so block V1 before registering it.
      await env.PINNED_PROVIDER.put(blockedOriginals, '');
      await env.PINNED_PROVIDER.put(blockedSource, '');
      selectPinnedSpec(current);
      expect(
        (await systemRepo.registerSystemSpec({ spec: current })).result,
      ).toMatchObject(success);
      expect(
        (
          await chain.enrollServiceReleases({
            attemptId: crypto.randomUUID(),
            acceptanceOrder: 1,
            catalogOrder: 1,
            releases: [{ version: 1 }, { version: 2, rebuildFrom: 1 }],
          })
        ).result,
      ).toMatchObject(success);
      expect((await newerRepo.awaitStartup()).result).toMatchObject(success);
      expect(await getRepoRows(newerRepo, 'materializationHead')).toMatchObject(
        [{ serviceIndex: 3 }],
      );
      await newerRepo.onAlarm();
      await expect
        .poll(() => newerHistory.getInputCheckpoint(), window)
        .toMatchObject({ result: { success: { serviceIndex: 3 } } });
      expect(
        (await newerHistory.getEvaluatedCommand({ serviceIndex: 1 })).result,
      ).toMatchObject({
        success: {
          ...parent,
          operations: [
            { operationName: 'create', resourceId: 'pat_rsv_withdrawn' },
          ],
        },
      });
      expect(await readCommand(4)).toBeNull();
      expect(await readOutbox()).toEqual([]);
      expect(userAdmissions).toHaveBeenCalledTimes(1);
      expect(await readProviderCalls()).toEqual(providerCalls);
      for (const [child, row] of [
        [commandChild, expectedRows[0]!],
        [externalChild, expectedRows[1]!],
      ] as const) {
        const { result } = await newerHistory.getEvaluatedCommand({
          serviceIndex: child.serviceIndex,
        });
        expect(result).toMatchObject({
          success: {
            ...child,
            operations: [{ operationName: 'create', resourceId: row.id }],
          },
        });
        expect(result).not.toHaveProperty('success.parentCommandId');
        const fresh = await chain.admitDirectCommand({
          command: {
            ...parentCommand,
            ...v2,

            commandName: child.commandName,
            payload: child.payload!,
          },
        });
        expect(fresh.result).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'command-admission-grant-invalid' },
        });
      }
      const rebuiltRows = [
        expectedRows[0],
        { ...expectedRows[1], value: '41 on reservations@2' },
      ];
      expect(await readSettlements(newerRepo)).toEqual(rebuiltRows);

      // The V2 parent can still run with its V1 extension withdrawn.
      const freshParent = await chain.admitDirectCommand({
        command: {
          ...parentCommand,
          ...v2,
          contractVersion: 2,
        },
      });
      expect(freshParent.result).toMatchObject({
        success: { serviceIndex: 4 },
      });
      expect((await chain.executeCommandsThrough(4)).result).toMatchObject(
        success,
      );
      expect(
        (await newerRepo.readEvaluatedCommand({ serviceIndex: 4 })).result,
      ).toMatchObject({ success: { operations: [], outcome: success } });
      expect(await readCommand(5)).toBeNull();
      expect(
        (await usersChain.getServiceCommand({ serviceIndex: 1 })).result,
      ).toEqual(usersCommand.result);
      expect(
        (await usersChain.getServiceCommand({ serviceIndex: 2 })).result,
      ).toEqual({ ...success, success: null });
      expect(userAdmissions).toHaveBeenCalledTimes(1);
      expect(await readProviderCalls()).toEqual(providerCalls);
      expect(await readSettlements(newerRepo)).toEqual(rebuiltRows);
    } finally {
      selectPinnedSpec(current);
      await env.PINNED_PROVIDER.delete(blockedSource);
      await env.PINNED_PROVIDER.delete(blockedOriginals);
    }
  },
  20_000,
);

testPinnedBranch(
  'branches before Service continuations and replays their frozen local writes',
  async () => {
    using alarm = vi
      .spyOn(ServiceChain.prototype, 'onAlarm')
      .mockResolvedValue(undefined);
    using userAdmissions = vi.spyOn(
      ServiceChain.prototype,
      'admitFromServiceChain',
    );
    const chain = source();
    const systemRepo = catalog();
    const current = readExecutingSystemSpec();
    const older = makeSystemSpec({ system: pinnedOlderConfig().system });
    const reservationId = 'rsv_branched';
    const parentCommand = {
      ...reservationWork,
      commandName: 'dispatchReservationProbe',
      payload: JSON.stringify({ reservationId }),
    } as const;
    const newerRepo = env.PINNED_NEWER_SERVICE_REPO.getByName(
      `svr_${fixture.systemId}/reservations/2`,
    );
    const olderHistory = env.PINNED_OLDER_SERVICE_VERSION_CHAIN.getByName(
      `svc_${fixture.systemId}/reservations/1`,
    );
    const newerHistory = env.PINNED_NEWER_SERVICE_VERSION_CHAIN.getByName(
      `svc_${fixture.systemId}/reservations/2`,
    );
    const blockedSource = 'replay-source-unavailable';
    const success = { _tag: 'Success' };

    try {
      selectPinnedSpec(older);
      expect(
        (await systemRepo.registerSystemSpec({ spec: older })).result,
      ).toMatchObject(success);
      expect((await systemRepo.initialize()).result).toMatchObject(success);
      const admission = await chain.admitDirectCommand({
        command: parentCommand,
      });
      expect(admission.result).toMatchObject({ success: { serviceIndex: 1 } });
      expect((await chain.executeCommandsThrough(1)).result).toMatchObject(
        success,
      );
      const parentPosition = { serviceIndex: 1 };
      const parent = await vi.waitFor(async () => {
        const { result } =
          await olderHistory.getEvaluatedCommand(parentPosition);
        expect(result).toMatchObject({
          success: {
            ...parentCommand,
            outcome: success,
            operations: [
              { operationName: 'command' },
              { operationName: 'external' },
            ],
          },
        });
        return result;
      }, window);

      // Import the finalized parent while both operations still await delivery.
      await env.PINNED_PROVIDER.put(blockedSource, '');
      selectPinnedSpec(current);
      expect(
        (await systemRepo.registerSystemSpec({ spec: current })).result,
      ).toMatchObject(success);
      expect(
        (
          await chain.enrollServiceReleases({
            attemptId: crypto.randomUUID(),
            acceptanceOrder: 1,
            catalogOrder: 1,
            releases: [{ version: 1 }, { version: 2, branchFrom: 1 }],
          })
        ).result,
      ).toMatchObject(success);
      expect((await newerRepo.awaitStartup()).result).toMatchObject(success);
      expect(await getRepoRows(newerRepo, 'branchImport')).toMatchObject([
        { caughtUpThrough: 1, acknowledged: true },
      ]);
      expect(
        (await newerHistory.getEvaluatedCommand(parentPosition)).result,
      ).toEqual(parent);
      expect(await readSettlements(newerRepo)).toEqual([]);
      expect(await readCommand(2)).toBeNull();
      expect(await readProviderCalls()).toEqual([]);
      expect(userAdmissions).not.toHaveBeenCalled();

      // V1 can publish originals and history while replay preparation is unavailable.
      alarm.mockRestore();
      await chain.onAlarm();
      await expect
        .poll(() => readCommand(3), window)
        .toMatchObject({
          origin: 'continuation',
          outcome: success,
        });
      const children = await Promise.all([readCommand(2), readCommand(3)]);
      expect((await newerRepo.catchupCommands(3)).result).toMatchObject(
        success,
      );
      await newerRepo.onAlarm();
      await expect
        .poll(() => newerHistory.getInputCheckpoint(), window)
        .toMatchObject({ result: { success: { serviceIndex: 3 } } });

      const expectedRows = [];
      for (const [operationIndex, commandName, id, value] of [
        [
          0,
          'finishReservedUser',
          `rst_command_${reservationId}`,
          'juniper:JUNIPER',
        ],
        [
          1,
          'finishReservedProbe',
          `rst_external_${reservationId}`,
          '41 on reservations@2',
        ],
      ] as const) {
        const child = children.find(
          command =>
            command?.origin === 'continuation' &&
            command.operationIndex === operationIndex,
        );
        if (!child || child.payload == null) {
          expect.fail(
            `Expected the ${commandName} continuation and its payload`,
          );
        }
        expect(child).toMatchObject({
          ...release,
          commandName,
          contractVersion: 1,
          sourceIndex: 1,
          operationIndex,
          outcome: success,
        });
        if (operationIndex === 0) {
          expect(child).toHaveProperty('declaration', {
            commandName: 'dispatchReservationProbe',
            extension: true,
            operationKey: 'register',
          });
        } else {
          expect(child).not.toHaveProperty('declaration');
        }
        expect(child).not.toHaveProperty('parentCommandId');
        expect(
          (
            await newerHistory.getEvaluatedCommand({
              serviceIndex: child.serviceIndex,
            })
          ).result,
        ).toMatchObject({
          success: {
            ...child,
            operations: [{ operationName: 'create', resourceId: id }],
          },
        });
        expectedRows.push({ id, commandId: child.id, value });
        const fresh = await chain.admitDirectCommand({
          command: {
            ...parentCommand,
            serviceVersion: 2,
            commandName,
            payload: child.payload,
          },
        });
        expect(fresh.result).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'command-admission-grant-invalid' },
        });
      }
      expect(await readSettlements(newerRepo)).toEqual(expectedRows);
      expect(await readCommand(4)).toBeNull();
      await expect.poll(readOutbox, window).toEqual([]);
      expect(userAdmissions).toHaveBeenCalledTimes(1);
      expect(await readProviderCalls()).toEqual([
        expect.stringMatching(/^provider\/rsv_branched\/1\//),
      ]);
    } finally {
      selectPinnedSpec(current);
      await env.PINNED_PROVIDER.delete(blockedSource);
    }
  },
  20_000,
);
