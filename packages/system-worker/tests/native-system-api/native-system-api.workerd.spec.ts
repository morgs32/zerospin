import { assert, it } from '@effect/vitest';
import { makeActor } from '@zerospin/core/actor/makeActor';
import { makeAggregate } from '@zerospin/core/aggregate/make/makeAggregate';
import { defineAggregateActor } from '@zerospin/core/aggregateActor/defineAggregateActor';
import {
  AggregateLegacySocketServerMessageSchema,
  AggregateSocketServerMessageSchema,
} from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { System } from '@zerospin/core/system/System';
import { readRpcEnvelope } from '@zerospin/core/utils/readRpcEnvelope';
import { makeZerospinError, type IResult } from '@zerospin/error';
import {
  captureTelemetry,
  emptyTelemetryBatch,
  type ISpanLinkRecord,
  type ITelemetryBatch,
} from '@zerospin/logger';
import {
  authorizeAggregateSession,
  decodeAggregateSession,
} from '@zerospin/owner-release-worker/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession';
import {
  AggregateVersionRepo,
  ServiceVersionRepo,
} from '@zerospin/owner-release-worker/VersionRepos';
import { makeSystemApi } from '@zerospin/sdk/server';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import { newHttpBatchRpcResponse, RpcTarget } from 'capnweb';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { env, withEnv } from 'cloudflare:workers';
import { inArray } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { afterEach, beforeEach, describe, expect, vi } from 'vitest';

import { connectionLocks } from '../../src/actorSocket/connectionLocks.ts';
import * as delivery from '../../src/actorSocket/delivery.ts';
import type { IState } from '../../src/actorSocket/types.ts';
import { AggregateActorChain } from '../../src/AggregateActorChain/AggregateActorChain.ts';
import { getAggregateActorChain } from '../../src/AggregateActorChain/getAggregateActorChain.ts';
import { AggregateActorVersionRepo } from '../../src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts';
import { aggregateActorVersionRepoNameUtils } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { AggregateApi } from '../../src/AggregateApi/AggregateApi.ts';
import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import * as access from '../../src/AggregateChain/requireSessionAccess.ts';
import { genesisDispositionChainHash } from '../../src/aggregateDispositionChainHash/aggregateDispositionChainHash.ts';
import { aggregateVersionRepoNameUtils } from '../../src/AggregateVersionRepo/aggregateVersionRepoName.ts';
import * as aggregateRepos from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { GatewayApi } from '../../src/GatewayApi/GatewayApi.ts';
import { GatewayRequest } from '../../src/GatewayApi/GatewayRequest.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getSystemSpec } from '../../src/getSystemSpec/getSystemSpec.ts';
import { makeRpcApi, rpcMethod } from '../../src/makeRpcApi/makeRpcApi.ts';
import { callActorRelease } from '../../src/ownerOperations/callActorRelease.ts';
import { WorkerTelemetryLive } from '../../src/repoServices/WorkerTelemetryLive.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { getServiceActorChain } from '../../src/ServiceActorChain/getServiceActorChain.ts';
import { ServiceActorChain } from '../../src/ServiceActorChain/ServiceActorChain.ts';
import { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
import { ServiceApi } from '../../src/ServiceApi/ServiceApi.ts';
import { appendServiceCommand } from '../../src/ServiceChain/appendServiceCommand.ts';
import { ServiceChain } from '../../src/ServiceChain/ServiceChain.ts';
import * as serviceRepos from '../../src/ServiceVersionRepo/getServiceVersionRepo.ts';
import { SystemApi } from '../../src/SystemApi/SystemApi.ts';
import { forwardSessionSocket } from '../../src/SystemRepo/handleFetch/forwardSessionSocket.ts';
import { consumeSessionWebSocketTicket } from '../../src/SystemRepo/sessionWebSocketTickets/consumeSessionWebSocketTicket.ts';
import { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
import * as workerConfiguration from '../../src/workerConfiguration/workerConfiguration.ts';
import { WorkerTelemetry } from '../../src/WorkerTelemetry/WorkerTelemetry.ts';
import { aggregateExpiryV1 as aggregateExpiry1 } from '../declarations/agents/aggregateExpiryV1.ts';
import { agentReservationV1 } from '../declarations/models/agentReservationV1.ts';
import { isWorkerdProject, testIn } from '../workerdProject.ts';

import config, { system } from './system.ts';

const systemTest = testIn('native-system-api');
const describeSystem = isWorkerdProject('native-system-api')
  ? describe
  : undefined;
const ticketTest = isWorkerdProject('native-system-api-colocated')
  ? it
  : systemTest;
const aggregateTest = testIn('native-system-api-aggregate');
const serviceTest = testIn('native-system-api-service');

declare global {
  namespace Cloudflare {
    interface Env {
      NATIVE_TEST_SYSTEM_REPO: DurableObjectNamespace<SystemRepo>;
      NATIVE_LEGACY_ACCOUNT_ACTOR: DurableObjectNamespace<AggregateActorVersionRepo>;
      NATIVE_LEGACY_MAILBOX_ACTOR: DurableObjectNamespace<AggregateActorVersionRepo>;
    }
  }
}

const spec = makeSystemSpec({ system });
const ticketRequest: { args: []; traceContext: null } = {
  args: [],
  traceContext: null,
};
const snapshot = (
  nodeId: string | null = null,
): { args: [{ nodeId: string | null }]; traceContext: null } => ({
  args: [{ nodeId }],
  traceContext: null,
});
const denied = { _tag: 'Failure', failure: { code: 'session-access-revoked' } };
const unavailable = {
  _tag: 'Failure',
  failure: { code: 'session-access-unavailable' },
};
const pendingReleaseReply = makeWorkerRpcEnvelope(
  makeZerospinError('owner-release-not-ready'),
);
const revokedSocket = { code: 4003, reason: 'session-access-revoked' };
const account = { aggregateName: 'account', aggregateVersion: 1 };
const reservations = { serviceName: 'reservations', serviceVersion: 1 };

const aggregateChain = (aggregateId: string, aggregateName = 'account') =>
  Effect.runSync(
    AggregateChain.getRepo({
      key: { systemId: getInstanceSystemId(), aggregateId, aggregateName },
    }),
  );
const serviceChain = () =>
  Effect.runSync(
    ServiceChain.getRepo({
      key: {
        systemId: getInstanceSystemId(),
        serviceName: reservations.serviceName,
      },
    }),
  );
const accountRepo = (aggregateId: string) =>
  env.AGGREGATE_VERSION_REPO.getByName(
    Effect.runSync(
      aggregateVersionRepoNameUtils.makeName({
        systemId: getInstanceSystemId(),
        ...account,
        aggregateId,
      }),
    ),
  );
const viewer = system.aggregates.account.releases[1].actors.viewer;
const viewerAddress = {
  ...account,
  actorName: viewer.name,
  actorVersion: viewer.version,
};
const viewerLock = makeAggregateSessionLock({
  identity: viewer.authentication.identity,
  ...viewerAddress,
  sessionName: 'reader',
  claimsSchema: viewer.claimsSchema,
  models: viewer.exposedModels,
  modelNames: Object.keys(viewer.exposedModels),
  contracts: viewer.contracts,
});
const viewerRequest = {
  sessionName: 'reader',
  aggregateSessionLock: viewerLock,
};
const viewerClaims = {
  aggregateId: 'acc_admitted',
  identity: { userId: 'reader/../space' },
  claims: {},
  projection: {},
  identityBindings: {},
};
const viewerApi = () =>
  new AggregateApi({ systemName: system.name, ...viewerAddress });
const viewerIdentity = {
  aggregateId: viewerClaims.aggregateId,
  credentials: { userId: viewerClaims.identity.userId },
};
const viewerKey = () => ({
  systemId: getInstanceSystemId(),
  ...viewerAddress,
  aggregateId: viewerClaims.aggregateId,
  identity: viewerClaims.identity,
});
const operator = system.services.reservations.releases[1].actors.operator;
const operatorAddress = {
  actorName: operator.name,
  actorVersion: operator.version,
};
const operatorClaims = {
  identity: { userId: 'service reader' },
  claims: { department: 'finance' },
};
const operatorLock = makeServiceSessionLock({
  identity: operator.authentication.identity,
  kind: 'service',
  ...reservations,
  ...operatorAddress,
  sessionName: 'operator',
  claimsSchema: operator.claimsSchema,
  models: operator.exposedModels,
  modelNames: Object.keys(operator.exposedModels),
  contracts: operator.contracts,
});
const operatorRequest = {
  sessionName: 'operator',
  serviceSessionLock: operatorLock,
};

beforeEach(async () => {
  if (isWorkerdProject('native-system-api')) return;
  const catalog = env.SYSTEM_REPO.getByName('system');
  expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
    'Success',
  );
});
afterEach(async () => {
  vi.restoreAllMocks();
  // The RPC method is inherited; spy restoration must not leave a public subclass shadow.
  Reflect.deleteProperty(SystemApi.prototype, 'healthcheck');
  await reset();
});

// Exercise retained ActorChain delivery using the checkpoint from the owning Actor Repo.
async function connectLegacyActorSocket(
  systemRepo: DurableObjectStub<SystemRepo>,
  { result }: { result: IResult<{ ticket: string }> },
) {
  if (result._tag === 'Failure') throw result.failure;
  const { ticket } = result.success;
  const admission = await runInDurableObject(systemRepo, instance =>
    Effect.runPromise(
      consumeSessionWebSocketTicket({
        db: instance.db,
        ticket,
        sessionFamily: 'aggregate',
      }),
    ),
  );
  if (admission.kind !== 'aggregateActor') {
    expect.fail('Expected an Aggregate admission');
  }
  const sourceKey = {
    systemId: getInstanceSystemId(),
    aggregateName: admission.aggregateName,
    aggregateId: admission.aggregateId,
    aggregateVersion: admission.aggregateVersion,
    actorName: admission.aggregateSessionLock.origin.actorName,
    actorVersion: admission.aggregateSessionLock.origin.actorVersion,
    identity: admission.claims.identity,
  };
  const chain = Effect.runSync(getAggregateActorChain({ key: sourceKey }));
  const namespace =
    sourceKey.aggregateName === 'account'
      ? env.NATIVE_LEGACY_ACCOUNT_ACTOR
      : env.NATIVE_LEGACY_MAILBOX_ACTOR;
  const repo = namespace.getByName(
    Effect.runSync(aggregateActorVersionRepoNameUtils.makeName(sourceKey)),
  );
  const enrollment = await Effect.runPromise(
    readRpcEnvelope(
      await repo.getRepoTableRows({ tableName: 'actorEnrollment' }),
    ),
  );
  const {
    rows: [checkpoint],
  } = Schema.decodeUnknownSync(
    Schema.Struct({
      rows: Schema.Array(
        Schema.Struct({
          caughtUpThrough: Schema.NullOr(Schema.Number),
          dispositionChainHash: Schema.NullOr(Schema.String),
        }),
      ),
    }),
  )(enrollment);
  if (
    typeof checkpoint?.caughtUpThrough === 'number' &&
    typeof checkpoint.dispositionChainHash === 'string'
  ) {
    expect(
      (
        await chain.initializeCheckpoint({
          sourceKey,
          checkpoint: {
            caughtUpThrough: checkpoint.caughtUpThrough,
            dispositionChainHash: checkpoint.dispositionChainHash,
          },
        })
      ).result._tag,
    ).toBe('Success');
    expect(
      (await repo.setSessionDemand('legacy-history-fixture', true)).result._tag,
    ).toBe('Success');
  }
  const response = await chain.fetch(
    new Request('https://tickets.example/ws-aggregate-session-commands', {
      headers: {
        Upgrade: 'websocket',
        'x-zerospin-admission': JSON.stringify(admission),
      },
    }),
  );
  return observeSocket(response);
}
// This suite still exercises the retained AggregateActorChain directly.
const TestAggregateSocketFrame = Schema.Union([
  AggregateSocketServerMessageSchema,
  AggregateLegacySocketServerMessageSchema,
]);

async function observeSocket(response: Response) {
  expect(response.status).toBe(101);
  const socket = response.webSocket;
  if (socket === null) expect.fail('Expected an Actor WebSocket');
  type IFrame = typeof TestAggregateSocketFrame.Type;
  const frames: IFrame[] = [];
  const closed: { code: number; reason: string }[] = [];
  const ready = Promise.withResolvers<IFrame>();
  let pending: PromiseWithResolvers<IFrame> | undefined = ready;
  const decode = Schema.decodeUnknownSync(
    Schema.fromJsonString(TestAggregateSocketFrame),
  );
  socket.addEventListener('message', event => {
    try {
      const frame = decode(event.data, { onExcessProperty: 'error' });
      frames.push(frame);
      if (pending === ready && frame.type === 'initializing') return;
      pending?.resolve(frame);
    } catch (error) {
      if (!pending) throw error;
      pending.reject(error);
    }
    pending = undefined;
  });
  socket.addEventListener('close', event => {
    closed.push({ code: event.code, reason: event.reason });
    pending?.reject(new Error(`Socket closed: ${event.code} ${event.reason}`));
    pending = undefined;
  });
  socket.accept();
  expect((await ready.promise).type).toBe('ready');
  function nextFrame() {
    if (closed.length) throw new Error('Socket already closed');
    if (pending) throw new Error('Already waiting for a frame');
    pending = Promise.withResolvers<IFrame>();
    return pending.promise;
  }
  return { socket, frames, closed, nextFrame };
}

const emptyReservations = {
  _tag: 'Success',
  success: {
    count: 0,
    fields: ['findFirst', 'findFirstOrThrow', 'findMany', 'models'],
  },
};
async function initializeApi() {
  const api = getNativeSystemApi(getInstanceSystemId());
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
  return api;
}

describeSystem?.('Organization access to Mailbox', () => {
  const mailboxKey = {
    aggregateId: 'mailbox',
    aggregateName: 'mailbox',
    aggregateVersion: 1,
  };
  const organizationKey = {
    aggregateId: 'organization',
    aggregateName: 'organization',
    aggregateVersion: 1,
  };
  const member = { mailboxId: 'mailbox', userId: 'carol' };
  const access = {
    ...organizationKey,
    origin: 'direct' as const,
    commandName: 'setAccess',
    contractVersion: 1,
  };
  const allowed = {
    _tag: 'Success',
    success: { _tag: 'Success' },
  };

  let mailbox: ReturnType<typeof aggregateChain>;
  let organization: ReturnType<typeof aggregateChain>;
  const progress = () =>
    runInDurableObject(mailbox, ({ db, schema }) =>
      db.select().from(schema.commandProgress).get(),
    );
  const mailboxRepo = () =>
    Effect.runPromise(
      aggregateRepos.getAggregateVersionRepo({
        key: { systemId: getInstanceSystemId(), ...mailboxKey },
      }),
    );
  const web = system.aggregates.mailbox.releases[1].actors.web;
  const webAddress = {
    aggregateName: 'mailbox',
    aggregateVersion: 1,
    actorName: web.name,
    actorVersion: web.version,
  };
  const request = {
    sessionName: 'reader',
    aggregateSessionLock: makeAggregateSessionLock({
      identity: web.authentication.identity,
      ...webAddress,
      sessionName: 'reader',
      claimsSchema: web.claimsSchema,
      models: web.exposedModels,
      modelNames: Object.keys(web.exposedModels),
      contracts: web.contracts,
    }),
  };
  const requestV2 = {
    ...request,
    aggregateSessionLock: {
      ...request.aggregateSessionLock,
      aggregateVersion: 2,
    },
  };
  const subject = {
    userId: member.userId,
    aggregateId: mailboxKey.aggregateId,
  };
  const firstNode = 'node_early';
  const authentication = {
    aggregateId: subject.aggregateId,
    credentials: { userId: subject.userId },
  };
  const mailboxApi = (aggregateVersion: number) =>
    new AggregateApi({
      systemName: system.name,
      ...webAddress,
      aggregateVersion,
    });
  const append = {
    ...mailboxKey,
    origin: 'direct' as const,
    commandName: 'append',
    contractVersion: 1,
  };
  const removal = {
    ...access,
    aggregateVersion: 2,
    payload: JSON.stringify({ ...member, allowed: false }),
  };

  const grant = {
    command: {
      ...access,
      payload: JSON.stringify({ ...member, allowed: true }),
    },
  };
  const initialize = {
    command: {
      ...mailboxKey,
      origin: 'direct' as const,
      commandName: 'initialize',
      contractVersion: 1,
      payload: JSON.stringify({ organizationId: organizationKey.aggregateId }),
    },
  };
  const earlier = {
    command: { ...append, payload: JSON.stringify({ value: 'earlier' }) },
  };
  beforeEach(async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    mailbox = aggregateChain('mailbox', 'mailbox');
    organization = aggregateChain('organization', 'organization');
  });

  async function pauseDelivery() {
    // Hold background delivery so access checks drive provider catch-up.
    for (const chain of [organization, mailbox]) {
      await runInDurableObject(chain, instance => {
        vi.spyOn(instance, 'onAlarm').mockResolvedValue(undefined);
      });
    }
  }
  it('keeps a neighboring Mailbox release live after retiring an established Actor socket', async () => {
    expect(
      (await organization.executeDirectCommand(grant)).result,
    ).toMatchObject(allowed);
    expect(
      (await mailbox.executeDirectCommand(initialize)).result,
    ).toMatchObject(allowed);

    async function follow(aggregateVersion: 1 | 2, nodeId: string) {
      const actor =
        await mailboxApi(aggregateVersion).authenticate(authentication);
      const session = await actor.openSession(
        aggregateVersion === 1 ? request : requestV2,
      );
      await expect
        .poll(
          async () => (await session.getSnapshot(snapshot(nodeId))).result,
          {
            timeout: 6000,
          },
        )
        .toMatchObject({ success: { aggregateIndex: 1 } });
      const { result } = await session.createWebSocketTicket(ticketRequest);
      if (result._tag === 'Failure') throw result.failure;
      const connection = await observeSocket(
        await SELF.fetch(
          `https://tickets.example/ws-aggregate-session-commands?ticket=${result.success.ticket}`,
          { headers: { Upgrade: 'websocket' } },
        ),
      );
      const { socket, frames } = connection;
      socket.send(
        JSON.stringify({
          type: 'resume',
          nodeId,
          aggregateIndex: 0,
          dispositionChainHash: genesisDispositionChainHash(),
          outcomeIndex: 0,
        }),
      );
      socket.send(
        JSON.stringify({
          type: 'readResourceChanges',
          request: { afterIndex: null },
        }),
      );
      const { page } = await vi.waitUntil(
        () => frames.find(frame => frame.type === 'resourcePage'),
        6000,
      );
      assert(page.checkpoint && page.view);
      socket.send(
        JSON.stringify({
          type: 'follow',
          checkpoint: page.checkpoint,
          view: page.view,
          outcomeIndex: 0,
        }),
      );
      await expect.poll(() => frames.at(-1)?.type).toBe('following');
      return { ...connection, [Symbol.dispose]: () => socket.close(1000) };
    }

    using surviving = await follow(1, 'node_surviving');
    using retired = await follow(2, 'node_retired');
    const release = { aggregateName: 'mailbox', aggregateVersion: 2 };
    const catalog = env.SYSTEM_REPO.getByName('system');
    const baseline = retired.frames.length;
    expect((await catalog.retireRelease(release)).result).toEqual({
      _tag: 'Success',
      success: { status: 'retired', release },
    });
    expect((await mailbox.executeDirectCommand(earlier)).result).toMatchObject(
      allowed,
    );

    if (retired.socket.readyState === WebSocket.OPEN) {
      retired.socket.send(
        JSON.stringify({
          type: 'readResourceChanges',
          request: { afterIndex: null },
        }),
      );
    }
    await expect.poll(() => retired.closed.at(0)).toEqual(revokedSocket);
    await expect
      .poll(() => surviving.frames.at(-1))
      .toMatchObject({
        type: 'livePatch',
        from: { aggregateIndex: 1 },
        through: { aggregateIndex: 2 },
        delta: {
          upserted: [{ modelName: 'mailbox', messages: '["earlier"]' }],
        },
        resolutions: [],
      });
    expect(
      retired.frames
        .slice(baseline)
        .filter(
          frame =>
            frame.type === 'resourcePage' ||
            frame.type === 'livePatch' ||
            frame.type === 'pushResolutions',
        ),
    ).toEqual([]);
  }, 20000);

  it('checks the Service Actor’s pinned Organization read again after an outage', async () => {
    await pauseDelivery();
    const access = await new ServiceApi({
      systemName: system.name,
      ...reservations,
    }).admit({ ...operatorAddress, credentials: { passcode: '2470' } });
    const request: { args: [{ serviceVersion: number }]; traceContext: null } =
      { args: [{ serviceVersion: 1 }], traceContext: null };
    const refused = await access.authorize(operatorRequest);
    expect((await refused.createWebSocketTicket(request)).result).toMatchObject(
      denied,
    );
    expect(
      (await organization.executeDirectCommand(grant)).result,
    ).toMatchObject(allowed);
    const outage = await runInDurableObject(organization, chain => {
      const prototype: typeof chain.replayCommandsFanout =
        Object.getPrototypeOf(chain.replayCommandsFanout);
      return vi
        .spyOn(prototype, 'getPage')
        .mockRejectedValue(new Error('Organization unavailable'));
    });
    try {
      const blocked = await access.authorize(operatorRequest);
      expect(
        (await blocked.createWebSocketTicket(request)).result,
      ).toMatchObject(unavailable);
    } finally {
      outage.mockRestore();
    }
    const retry = await access.authorize(operatorRequest);
    expect((await retry.createWebSocketTicket(request)).result).toMatchObject({
      _tag: 'Success',
      success: {
        claims: { identity: { userId: 'carol' }, identityBindings: {} },
      },
    });
  });

  it('denies an outsider without disclosing a snapshot or issuing a ticket', async () => {
    const grantReply = await organization.executeDirectCommand(grant);
    expect(grantReply.result).toMatchObject(allowed);
    const initialized = await mailbox.executeDirectCommand(initialize);
    expect(initialized.result).toMatchObject(allowed);
    const api = mailboxApi(1);
    const outsider = await api.authenticate({
      ...authentication,
      credentials: { userId: 'outsider' },
    });
    const before = await progress();
    expect(
      (
        await mailbox.admitDirectCommand({
          command: {
            ...append,
            ...webAddress,
            claims: { identity: { userId: 'outsider' }, claims: {} },
            payload: JSON.stringify({ value: 'forbidden' }),
          },
        })
      ).result,
    ).toMatchObject(denied);
    expect((await progress())?.admittedThroughIndex).toEqual(
      before?.admittedThroughIndex,
    );
    const refused = await outsider.openSession(request);
    const { result } = await refused.getSnapshot(snapshot());
    expect(result).toMatchObject(denied);
    expect(result).not.toHaveProperty('success');
    expect(
      (await refused.createWebSocketTicket(ticketRequest)).result,
    ).toMatchObject(denied);
  });

  it('binds the Node before its first push and refuses replay before enrollment', async () => {
    const grantReply = await organization.executeDirectCommand(grant);
    expect(grantReply.result).toMatchObject(allowed);
    const initialized = await mailbox.executeDirectCommand(initialize);
    expect(initialized.result).toMatchObject(allowed);

    await pauseDelivery();
    const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
    const identity = await mailboxApi(1).authenticate(authentication);
    const session = await identity.openSession(request);
    const next = await mailboxApi(2).authenticate(authentication);
    const other = await next.openSession(requestV2);
    expect((await other.createWebSocketTicket(ticketRequest)).result._tag).toBe(
      'Success',
    );

    await expect
      .poll(
        async () => (await session.getSnapshot(snapshot(firstNode))).result,
        { timeout: 6000 },
      )
      .toMatchObject({ success: { aggregateIndex: 1 } });
    // A different release cannot claim this Node before its first push.
    await expect
      .poll(async () => (await other.getSnapshot(snapshot(firstNode))).result, {
        timeout: 6000,
      })
      .toMatchObject({ failure: { code: 'node-admission-identity-mismatch' } });

    const secondDevice = await identity.openSession(request);
    const phone = { nodeId: 'node_phone' };
    expect(
      (await secondDevice.getSnapshot({ args: [phone], traceContext: null }))
        .result,
    ).toMatchObject({ success: { aggregateIndex: 1 } });
    const early = await connectLegacyActorSocket(
      systemRepo,
      await secondDevice.createWebSocketTicket(ticketRequest),
    );
    expect(
      (
        await secondDevice.getBrowserCommands({
          args: [{ aggregateVersion: 1, afterAggregateIndex: 0 }],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({ failure: { code: 'session-replay-cursor-invalid' } });
    early.socket.send(
      JSON.stringify({
        type: 'resume',
        ...phone,
        aggregateIndex: 0,
        outcomeIndex: 0,
        dispositionChainHash: genesisDispositionChainHash(),
      }),
    );
    await expect
      .poll(() => early.frames.at(-1))
      .toMatchObject({ type: 'state-required', reason: 'checkpoint-conflict' });
    expect(early.frames.some(frame => frame.type === 'commands')).toBe(false);
  });

  it('withholds a waiting Mailbox batch from live and lagging sockets, then replays after regrant', async () => {
    const grantReply = await organization.executeDirectCommand(grant);
    expect(grantReply.result).toMatchObject(allowed);
    const initialized = await mailbox.executeDirectCommand(initialize);
    expect(initialized.result).toMatchObject(allowed);

    await pauseDelivery();
    const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
    const systemId = getInstanceSystemId();

    const identity = await mailboxApi(1).authenticate(authentication);
    const session = await identity.openSession(request);
    const first = await session.createWebSocketTicket(ticketRequest);
    if (first.result._tag === 'Failure') throw first.result.failure;
    expect(first.result.success).not.toHaveProperty('grantId');

    await expect
      .poll(
        async () => (await session.getSnapshot(snapshot(firstNode))).result,
        { timeout: 6000 },
      )
      .toMatchObject({ success: { aggregateIndex: 1 } });
    const baseline = (await session.getSnapshot(snapshot(firstNode))).result;
    if (baseline._tag !== 'Success') expect.fail(JSON.stringify(baseline));
    expect(baseline.success).not.toHaveProperty('grantId');

    const resume = JSON.stringify({
      type: 'resume',
      nodeId: firstNode,
      outcomeIndex: 0,
      aggregateIndex: 1,
      dispositionChainHash: baseline.success.dispositionChainHash,
    });
    const live = await connectLegacyActorSocket(systemRepo, first);
    live.socket.send(resume);
    await expect.poll(() => live.frames.at(-1)?.type).toBe('replay-complete');
    const lagging = await connectLegacyActorSocket(
      systemRepo,
      await session.createWebSocketTicket(ticketRequest),
    );
    const provider = await Effect.runPromise(
      aggregateRepos.getAggregateVersionRepo({
        key: { systemId, ...organizationKey },
      }),
    );
    // Pause after the immutable rows have been appended but before their access check.
    const batchFixed = Promise.withResolvers<void>();
    const releaseReplay = Promise.withResolvers<void>();
    await runInDurableObject(organization, chain => {
      const queue = chain.replayCommandsFanout;
      const getPage = queue.getPage.bind(queue);
      const prototype: typeof queue = Object.getPrototypeOf(queue);
      vi.spyOn(prototype, 'getPage').mockImplementationOnce(async request => {
        batchFixed.resolve();
        await releaseReplay.promise;
        return getPage(request);
      });
    });

    const backlog = await mailbox.executeDirectCommand(earlier);
    expect(backlog.result).toMatchObject(allowed);
    // Wait inside the owning Durable Object so workerd keeps each I/O context local.
    await runInDurableObject(organization, () => batchFixed.promise);
    // The protected replay must catch up through the revocation.
    expect(
      (await organization.executeDirectCommand({ command: removal })).result,
    ).toMatchObject(allowed);
    expect(await provider.readReleaseApi('canAccessMailbox', member)).toEqual({
      _tag: 'Success',
      success: true,
    });
    await runInDurableObject(organization, () => releaseReplay.resolve());
    await expect.poll(() => live.closed.at(0)).toEqual(revokedSocket);
    expect(live.frames.some(frame => frame.type === 'commands')).toBe(false);
    lagging.socket.send(resume);
    await expect.poll(() => lagging.closed.at(0)).toEqual(revokedSocket);
    expect(lagging.frames.filter(frame => frame.type === 'commands')).toEqual(
      [],
    );

    const cursor = { aggregateVersion: 1, afterAggregateIndex: 1 };
    const { result } = await session.getBrowserCommands({
      args: [cursor],
      traceContext: null,
    });
    expect(result).toMatchObject(denied);
    expect(result).not.toHaveProperty('success');
    expect(await provider.readReleaseApi('canAccessMailbox', member)).toEqual({
      _tag: 'Success',
      success: false,
    });
    expect(await progress()).toMatchObject({ finalizedThroughIndex: 2 });
    // A device that missed the denial can catch up from its original checkpoint.
    const restored = {
      ...access,
      aggregateVersion: 2,
      payload: JSON.stringify({ ...member, allowed: true }),
    };
    expect(
      (await organization.executeDirectCommand({ command: restored })).result,
    ).toMatchObject(allowed);

    expect(
      (await session.getBrowserCommands({ args: [cursor], traceContext: null }))
        .result,
    ).toMatchObject({ success: { commands: [{ aggregateIndex: 2 }] } });
  }, 45000);

  it('rejects an invalid access subject', async () => {
    const consumer = await mailboxRepo();
    expect(
      (
        await consumer.checkSessionAccess({
          actorName: '',
          origin: 'session',
          claims: {},
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'session-access-subject-invalid' },
    });
  });
  it('rejects unknown release read modes before granting access', async () => {
    const consumer = await mailboxRepo();
    await expect(async () => {
      // @ts-expect-error An unknown read mode must never select ordinary reads.
      await consumer.readReleaseApi('values', undefined, 'latest');
    }).rejects.toThrow('Invalid Aggregate API read mode');
  });

  it.each([
    {
      access: 'retained',
      revoked: false,
      result: { _tag: 'Success' },
      messages: ['earlier', 'original', 'next'],
    },
    {
      access: 'revoked',
      revoked: true,
      // Revocation followed admission, so the release records the execution denial.
      result: { _tag: 'Failure', failure: { code: 'actor-access-denied' } },
      messages: ['earlier', 'next'],
    },
  ])(
    'retries admitted work in order after an Organization outage with access $access',
    async ({ revoked, result, messages }) => {
      const grantReply = await organization.executeDirectCommand(grant);
      expect(grantReply.result).toMatchObject(allowed);
      const initialized = await mailbox.executeDirectCommand(initialize);
      expect(initialized.result).toMatchObject(allowed);

      await pauseDelivery();
      const identity = await mailboxApi(1).authenticate(authentication);
      const session = await identity.openSession(request);
      await expect
        .poll(
          async () => (await session.getSnapshot(snapshot(firstNode))).result,
          { timeout: 6000 },
        )
        .toMatchObject({ success: { aggregateIndex: 1 } });
      const consumer = await mailboxRepo();
      const previous = await mailbox.executeDirectCommand(earlier);
      expect(previous.result).toMatchObject(allowed);

      const command = {
        commandName: append.commandName,
        contractVersion: append.contractVersion,
        aggregateId: subject.aggregateId,
        ...webAddress,
        claims: {
          aggregateId: subject.aggregateId,
          identity: { userId: subject.userId },
          identityBindings: request.aggregateSessionLock.identityBindings,
          claims: {},
          projection: {},
        },
        sessionName: 'reader',
        nodeId: firstNode,
        sessionId: 'sesn_writer' as const,
        sessionIndex: 1,
        pushIndex: 1,
        payload: JSON.stringify({ value: 'original' }),
      };
      const pending = (
        await mailbox.admitFromAggregateNode({ commands: [command] })
      ).result;
      if (
        pending._tag !== 'Success' ||
        pending.success[0]?._tag !== 'Admitted'
      ) {
        expect.fail(JSON.stringify(pending));
      }
      expect(
        (await mailbox.admitFromAggregateNode({ commands: [command] })).result,
      ).toEqual(pending);
      expect(
        (
          await mailbox.admitFromAggregateNode({
            commands: [
              { ...command, payload: JSON.stringify({ value: 'different' }) },
            ],
          })
        ).result,
      ).toMatchObject({ failure: { code: 'node-admission-conflict' } });
      expect(
        (
          await mailbox.admitDirectCommand({
            command: { ...append, payload: JSON.stringify({ value: 'next' }) },
          })
        ).result._tag,
      ).toBe('Success');

      const outage = await runInDurableObject(organization, chain => {
        const prototype: typeof chain.replayCommandsFanout =
          Object.getPrototypeOf(chain.replayCommandsFanout);
        return vi
          .spyOn(prototype, 'getPage')
          .mockRejectedValue(
            new Error('Organization replay temporarily unavailable'),
          );
      });
      expect((await mailbox.executeCommandsThrough(4)).result).toMatchObject(
        unavailable,
      );
      expect(
        (await session.getSnapshot(snapshot(firstNode))).result,
      ).toMatchObject(unavailable);
      const next = await mailboxApi(2).authenticate(authentication);
      const blocked = await next.openSession(requestV2);
      expect(
        (await blocked.createWebSocketTicket(ticketRequest)).result,
      ).toMatchObject(unavailable);
      expect(
        (
          await mailbox.admitFromAggregateNode({
            commands: [{ ...command, sessionIndex: 2, pushIndex: 2 }],
          })
        ).result,
      ).toMatchObject(unavailable);
      expect(await progress()).toMatchObject({
        admittedThroughIndex: 4,
        finalizedThroughIndex: 2,
      });
      expect(
        (await mailbox.getAggregateCommand({ aggregateIndex: 3 })).result,
      ).toMatchObject({
        success: { id: pending.success[0].id, outcome: null },
      });
      expect(await consumer.readReleaseApi('values', undefined)).toEqual({
        _tag: 'Success',
        success: ['earlier'],
      });

      outage.mockRestore();
      if (revoked) {
        expect(
          (await organization.executeDirectCommand({ command: removal }))
            .result,
        ).toMatchObject(allowed);
      }
      await expect
        .poll(async () => (await mailbox.executeCommandsThrough(4)).result, {
          timeout: 6000,
        })
        .toMatchObject({ _tag: 'Success' });
      expect(
        (await mailbox.getAggregateCommand({ aggregateIndex: 3 })).result,
      ).toMatchObject({
        success: {
          id: pending.success[0].id,
          aggregateIndex: 3,
          outcome: {
            ...result,
            finalizedAt: expect.any(Date),
          },
        },
      });
      expect(
        (
          await mailbox.getAggregateCommand({
            aggregateIndex: 4,
          })
        ).result,
      ).toMatchObject({
        success: { outcome: { _tag: 'Success' } },
      });

      expect(await consumer.readReleaseApi('values', undefined)).toEqual({
        _tag: 'Success',
        success: messages,
      });
    },
    45000,
  );
});

systemTest(
  'reports escaping RPC encoding failures while ordinary refusals stay quiet',
  async () => {
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
    const refusal = makeZerospinError('diagnostic-test-refused');
    const envelope = await config.managedRuntime.runPromise(
      makeWorkerRpcEnvelope(Effect.fail(refusal)),
    );
    expect(envelope.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: refusal.code },
    });
    expect(diagnostic).not.toHaveBeenCalled();

    const defect = {
      code: 'diagnostic-test-defect',
      detail: 'unhandled object',
    };
    await expect(
      config.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(Effect.die(defect)),
      ),
    ).rejects.toBe(defect);
    expect(diagnostic).toHaveBeenCalledTimes(1);
    expect(diagnostic.mock.calls[0]?.[0]).toContain('makeWorkerRpcEnvelope');
    expect(diagnostic.mock.calls[0]?.[0]).toContain(defect.code);
    expect(diagnostic.mock.calls[0]?.[0]).toContain(defect.detail);

    const cause = Cause.combine(
      Cause.fail(refusal),
      Cause.die(new Error('diagnostic-test-composite-defect')),
    );
    await expect(
      config.managedRuntime.runPromise(
        makeWorkerRpcEnvelope(Effect.failCause(cause)),
      ),
    ).rejects.toBe(cause);
    expect(diagnostic).toHaveBeenCalledTimes(2);
    expect(diagnostic.mock.calls[1]?.[0]).toContain(refusal.code);
    expect(diagnostic.mock.calls[1]?.[0]).toContain(
      'diagnostic-test-composite-defect',
    );
  },
);

systemTest(
  'reports a native API callback defect with its method name and original error',
  async () => {
    const diagnostic = vi.spyOn(console, 'error').mockImplementation(() => {});
    const callbackDefect = new Error('diagnostic-test-callback-defect');
    const Api = makeRpcApi('DiagnosticApi', {
      callback: rpcMethod({
        name: 'DiagnosticApi.callback',
        schema: Schema.Struct({}),
        parseError: {
          code: 'diagnostic-test-request-invalid',
          prefix: 'Invalid diagnostic request',
        },
      })(() => Effect.succeed('ready'), {
        onSuccess: () => {
          throw callbackDefect;
        },
        onFailure: failure => failure,
      }),
    });
    await expect(new Api().callback({})).rejects.toBe(callbackDefect);
    expect(diagnostic).toHaveBeenCalledTimes(1);
    expect(diagnostic.mock.calls[0]?.[0]).toContain('DiagnosticApi.callback');
    expect(diagnostic.mock.calls[0]?.[0]).toContain(callbackDefect.message);
  },
);

describeSystem?.('Native typed SystemApi', () => {
  const release = reservations;
  const service = system.services.reservations.releases[1];
  const agentAccount = system.aggregates['agent-account'].releases[1];
  const accountRelease = system.aggregates.account.releases[1];
  it('authenticates through the hosted binding without opening an owner', async () => {
    const props = {
      ...release,
      request: { credentials: { token: 'reader' } },
      actorName: 'reader',
      actorVersion: 1,
    };
    const claims = { userId: 'reader' };
    const authenticateServiceActor = vi.fn(async () => ({
      result: { _tag: 'Success', success: claims },
      telemetry: emptyTelemetryBatch(),
    }));
    const result = await withEnv(
      {
        ...env,
        ZEROSPIN_HOSTED_INSTANCE_ROUTING: { authenticateServiceActor },
      },
      () =>
        Effect.runPromise(
          callActorRelease({
            release,
            local: Effect.die('Expected a hosted call'),
            remote: (worker, systemId) =>
              worker.authenticateServiceActor(systemId, props),
          }),
        ),
    );
    expect(result).toEqual(claims);
    expect(authenticateServiceActor).toHaveBeenCalledWith(
      getInstanceSystemId(),
      props,
    );
  });

  it('routes the Service upgrade directly to the verified Actor identity', async () => {
    const systemId = getInstanceSystemId();
    const admission = {
      ...release,
      kind: 'serviceActor' as const,
      projection: {},
      nodeId: 'node_phone',
      claims: operatorClaims,
      serviceSessionLock: operatorLock,
    };
    const fetch = vi
      .spyOn(ServiceActorChain.prototype, 'fetch')
      .mockImplementation(async function (
        this: ServiceActorChain,
        request: Request,
      ) {
        expect(this.key).toEqual({
          systemId,
          serviceName: release.serviceName,
          actorName: operator.name,
          identity: operatorClaims.identity,
        });
        expect(new URL(request.url).search).toBe('');
        expect(
          JSON.parse(request.headers.get('x-zerospin-admission')!),
        ).toEqual(admission);
        expect(request.headers.has('x-zerospin-owner-release')).toBe(false);
        expect(request.headers.has('x-zerospin-actor-chain')).toBe(false);
        return new Response('forwarded');
      });
    const response = await Effect.runPromise(
      forwardSessionSocket({
        request: new Request(
          'https://system.test/ws-service-session-commands?ticket=spent',
          {
            headers: {
              Upgrade: 'websocket',
              'x-zerospin-owner-release': 'forged',
              'x-zerospin-actor-chain': 'forged',
              'x-zerospin-admission': 'forged',
            },
          },
        ),
        systemId,
        admission,
      }),
    );
    expect(await response.text()).toBe('forwarded');
    expect(fetch).toHaveBeenCalledOnce();
  });

  const url = 'https://instance.test';

  function routeHttp() {
    return vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input, init) => SELF.fetch(input, init));
  }
  it('selects exact release methods over one authenticated HTTP batch per call', async () => {
    await initializeApi();
    const fetch = routeHttp();
    const client = makeSystemApi({ url, secretKey: 'sk_dev' });
    const account = client.getAggregateApi(accountRelease, 'alice');
    const upgraded = client.getAggregateApi(
      system.aggregates.account.releases[2],
      'alice',
    );
    const reservations = client.getServiceApi(service);
    expect(upgraded.queries).not.toHaveProperty('countReservations');

    const read = account.queries.countReservations('all');
    expect(fetch).not.toHaveBeenCalled();
    expect(await Effect.runPromise(read)).toEqual(emptyReservations);
    expect(
      await Effect.runPromise(reservations.queries.countReservations('all')),
    ).toEqual(emptyReservations);
    for (const refused of [
      account.queries.countReservations('refused'),
      reservations.queries.countReservations('refused'),
    ]) {
      expect(await Effect.runPromise(refused)).toEqual({
        _tag: 'Failure',
        failure: 'reservation-read-refused',
      });
    }
    expect(fetch).toHaveBeenCalledTimes(4);
  });
  it('fails both named query Effects on a broken connection', async () => {
    using fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('offline'));
    const client = makeSystemApi({ url, secretKey: 'sk_dev' });
    for (const read of [
      client
        .getAggregateApi(accountRelease, 'alice')
        .queries.countReservations('all'),
      client.getServiceApi(service).queries.countReservations('all'),
    ]) {
      expect(await Effect.runPromise(Effect.flip(read))).toMatchObject({
        code: 'release-query-failed',
        message: 'offline',
      });
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it('fails the Effect for a malformed named query reply', async () => {
    class Queries extends RpcTarget {
      countReservations() {
        return { result: { _tag: 'Success', success: { count: 0 } } };
      }
    }
    class Gateway extends RpcTarget {
      getServiceApi() {
        return new Queries();
      }
    }
    using fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input, init) =>
        newHttpBatchRpcResponse(new Request(input, init), new Gateway()),
      );
    const api = makeSystemApi({ url, secretKey: 'sk_dev' }).getServiceApi(
      service,
    );
    const failure = await Effect.runPromise(
      api.queries.countReservations('all').pipe(Effect.flip),
    );
    expect(failure).toMatchObject({ code: 'release-query-response-invalid' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('rejects malformed Aggregate API input over HTTP', async () => {
    await initializeApi();
    routeHttp();
    const api = makeSystemApi({
      url,
      secretKey: 'sk_dev',
    }).getAggregateApi(accountRelease, 'alice');
    await expect(
      // @ts-expect-error Exercise server input decoding with a mismatched wire payload.
      Effect.runPromise(api.queries.countReservations(0)),
    ).rejects.toThrow(/all/);
  });
  it('rejects a publishable key for Aggregate and Service HTTP methods', async () => {
    await initializeApi();
    routeHttp();
    using aggregateLookup = vi.spyOn(aggregateRepos, 'getAggregateVersionRepo');
    using serviceLookup = vi.spyOn(serviceRepos, 'getServiceVersionRepo');
    const client = makeSystemApi({ url, secretKey: 'pk_dev' });
    await expect(
      Effect.runPromise(
        client
          .getAggregateApi(accountRelease, 'alice')
          .queries.countReservations('all'),
      ),
    ).rejects.toThrow('A secret API key is required');
    await expect(
      Effect.runPromise(
        client.getServiceApi(service).queries.countReservations('all'),
      ),
    ).rejects.toThrow('A secret API key is required');
    expect(aggregateLookup).not.toHaveBeenCalled();
    expect(serviceLookup).not.toHaveBeenCalled();
  });
  it.effect('reads committed rows from the addressed Aggregate ID', () =>
    Effect.gen(function* () {
      const api = yield* Effect.promise(initializeApi);
      const db = makeQueryDbVersion({ models: accountRelease.models });
      const query = db.findFirst(agentReservationV1, {
        columns: { id: true, expiresAt: true },
      });
      const accounts = [
        ['alice', 100],
        ['bob', 200],
      ] as const;
      for (const [aggregateId, expiresAt] of accounts) {
        const outcome = yield* api.executeSystemAggregateCommand(
          accountRelease,
          {
            aggregateId,
            contractName: 'changeAggregateReservation',
            payload: {
              reservationId: 'arv_shared',
              expiresAt,
              action: 'create',
            },
          },
        );
        expect(outcome._tag).toBe('Success');
      }
      for (const [aggregateId, expected] of accounts) {
        const row = yield* api.executeAggregateQuery({
          ...account,

          aggregateId,
          query,
        });
        expect(row).toEqual({ id: 'arv_shared', expiresAt: expected });
      }
    }),
  );

  function pauseApplicationAccess(aggregateId: string) {
    const lookup = SystemRepo.prototype.getExecutableOwnerSpec;
    return vi
      .spyOn(SystemRepo.prototype, 'getExecutableOwnerSpec')
      .mockImplementation(function (this: SystemRepo, release, id?: string) {
        if (id !== aggregateId && !('serviceName' in release)) {
          return lookup.call(this, release, id);
        }
        return Effect.runPromise(pendingReleaseReply);
      });
  }

  it('refuses invalid credentials without initializing the requested Aggregate ID', async () => {
    await initializeApi();
    const aggregateId = 'unverified';
    const pending = pauseApplicationAccess(aggregateId);
    const access = await viewerApi().authenticate({
      aggregateId,
      credentials: { userId: 'refused' },
    });
    const session = await access.openSession(viewerRequest);
    expect((await session.getSnapshot(snapshot())).result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-authentication-failed' },
    });
    expect(pending).not.toHaveBeenCalledWith(account, aggregateId);
    const catalog = env.SYSTEM_REPO.getByName('system');
    expect(
      (await catalog.hasAggregate({ aggregateName: 'account', aggregateId }))
        .result,
    ).toEqual({ _tag: 'Success', success: false });
  });

  it('blocks claimless SystemApi commands before either Chain assigns a position', async () => {
    const api = await initializeApi();
    const aggregateId = 'waiting';
    const aggregate = aggregateChain(aggregateId);
    const reservationsChain = serviceChain();
    await reservationsChain.awaitStartup();
    const beforeAggregate = await aggregateProgress(aggregate);
    const beforeService = await serviceProgress(reservationsChain);
    const write = api.executeSystemAggregateCommand(accountRelease, {
      aggregateId,
      contractName: 'changeAggregateReservation',
      payload: {
        reservationId: 'arv_waiting',
        expiresAt: 100,
        action: 'create',
      },
    });
    const create = api.executeServiceCommand(service, {
      contractName: 'createReservation',
      payload: { reservationId: 'rsv_waiting', expiresAt: 100 },
    });
    const pending = pauseApplicationAccess(aggregateId);
    env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY = 'hosted-readiness';
    try {
      const aggregateExit = await Effect.runPromiseExit(write);
      const serviceExit = await Effect.runPromiseExit(create);
      for (const failure of [
        Exit.findErrorOption(aggregateExit),
        Exit.findErrorOption(serviceExit),
      ]) {
        expect(failure).toMatchObject({
          value: { code: 'owner-release-not-ready' },
        });
      }
      expect(await aggregateProgress(aggregate)).toEqual(beforeAggregate);
      expect(await serviceProgress(reservationsChain)).toEqual(beforeService);
    } finally {
      delete env.ZEROSPIN_HOSTED_DEPLOYMENT_KEY;
      pending.mockRestore();
    }
    expect((await Effect.runPromise(write))._tag).toBe('Success');
    expect((await Effect.runPromise(create))._tag).toBe('Success');
  });

  it('keeps a pending Aggregate instance and Service closed to public reads', async () => {
    const api = await initializeApi();
    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const aggregateId = 'waiting';
    const query = makeQueryDbVersion({
      models: accountRelease.models,
    }).findMany(agentReservationV1);
    const read = api.executeAggregateQuery({ ...account, aggregateId, query });
    const address = { ...account, aggregateId, zerospinSecretKey: 'sk_dev' };
    const serviceAddress = { ...reservations, zerospinSecretKey: 'sk_dev' };
    const pending = pauseApplicationAccess(aggregateId);
    expect(
      Exit.findErrorOption(await Effect.runPromiseExit(read)),
    ).toMatchObject({
      value: { code: 'owner-release-not-ready' },
    });
    await expect(gateway.getAggregateApi(address)).rejects.toThrow(
      'owner-release-not-ready',
    );
    await expect(gateway.getServiceApi(serviceAddress)).rejects.toThrow(
      'owner-release-not-ready',
    );
    expect(
      await Effect.runPromise(
        api.executeAggregateQuery({
          ...account,
          aggregateId: 'already-ready',
          query,
        }),
      ),
    ).toEqual([]);
    pending.mockRestore();
    expect(await Effect.runPromise(read)).toEqual([]);
    const opened = [
      await gateway.getAggregateApi(address),
      await gateway.getServiceApi(serviceAddress),
    ];
    for (const api of opened) {
      expect(await api.countReservations!('all')).toMatchObject(
        emptyReservations,
      );
    }
  });

  it('refuses Sessions while the Aggregate read grant and Service release are pending', async () => {
    await initializeApi();
    const aggregateId = 'waiting';
    const pending = pauseApplicationAccess(aggregateId);
    const register = SystemRepo.prototype.registerReleaseUse;
    vi.spyOn(SystemRepo.prototype, 'registerReleaseUse').mockImplementation(
      function (this: SystemRepo, registration, hosted) {
        return registration.repoType === 'AggregateVersionRepo'
          ? Effect.runPromise(pendingReleaseReply)
          : register.call(this, registration, hosted);
      },
    );
    const actor = await viewerApi().authenticate({
      ...viewerIdentity,
      aggregateId,
    });
    const access = await new ServiceApi({
      systemName: system.name,
      ...reservations,
    }).admit({
      ...operatorAddress,
      credentials: { passcode: '2468' },
    });
    expect(pending).not.toHaveBeenCalledWith(account, aggregateId);
    const aggregateSession = await actor.openSession(viewerRequest);
    const serviceSession = await access.authorize(operatorRequest);
    for (const session of [aggregateSession, serviceSession]) {
      expect((await session.getSnapshot(snapshot())).result).toMatchObject(
        unavailable,
      );
    }
  });

  it('rechecks retained release capabilities until their reads are ready', async () => {
    await initializeApi();
    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const zerospinSecretKey = 'sk_dev';
    const accountApi = await gateway.getAggregateApi({
      ...account,
      aggregateId: 'waiting',
      zerospinSecretKey,
    });
    const serviceApi = await gateway.getServiceApi({
      ...reservations,
      zerospinSecretKey,
    });
    const pending = vi
      .spyOn(SystemRepo.prototype, 'registerReleaseUse')
      .mockResolvedValue(await Effect.runPromise(pendingReleaseReply));
    for (const api of [accountApi, serviceApi]) {
      await expect(api.countReservations!('all')).rejects.toThrow(
        'owner-release-not-ready',
      );
    }
    pending.mockRestore();
    for (const api of [accountApi, serviceApi]) {
      expect(await api.countReservations!('all')).toMatchObject(
        emptyReservations,
      );
    }
  });

  it('serves explicit historical Aggregate and Service releases until retirement', async () => {
    const catalog = env.SYSTEM_REPO.getByName('system');
    const historical = spec;
    const current = makeSystemSpec({
      system: makeSystem({
        name: system.name,
        aggregates: {
          account: system.aggregates.account,
          organization: system.aggregates.organization,
        },
        services: { reservations: system.services.reservations },
      }),
    });
    for (const spec of [historical, current]) {
      expect((await catalog.registerSystemSpec({ spec })).result._tag).toBe(
        'Success',
      );
    }
    using _serving = vi
      .spyOn(workerConfiguration, 'readExecutingSystemSpec')
      .mockReturnValue(current);
    const aggregate = { aggregateName: 'agent-account', aggregateVersion: 1 };
    const service = { serviceName: 'agent-reservations', serviceVersion: 1 };
    const db = makeQueryDbVersion({
      models: { agentReservation: agentReservationV1 },
    });
    const query = db.findMany(agentReservationV1);
    const api = getNativeSystemApi(getInstanceSystemId());
    const aggregateRead = api.executeAggregateQuery({
      ...aggregate,
      aggregateId: 'historical',
      query,
    });
    const serviceRead = api.executeServiceQuery({ ...service, query });
    expect(await Effect.runPromise(aggregateRead)).toEqual([]);
    expect(await Effect.runPromise(serviceRead)).toEqual([]);

    const gateway = new GatewayApi(
      Layer.succeed(GatewayRequest, { signal: undefined }),
    );
    const gatewayAddress = {
      publishableKey: 'pk_dev',
      systemName: system.name,
      version: 1,
    };
    const aggregateAddress = {
      ...gatewayAddress,
      name: aggregate.aggregateName,
      actorName: 'viewer',
      actorVersion: 1,
    };
    const serviceAddress = { ...gatewayAddress, name: service.serviceName };
    expect(await gateway.aggregate(aggregateAddress)).toBeInstanceOf(
      AggregateApi,
    );
    expect(await gateway.service(serviceAddress)).toBeInstanceOf(ServiceApi);
    for (const release of [aggregate, service]) {
      expect((await catalog.retireRelease(release)).result).toEqual({
        _tag: 'Success',
        success: { status: 'retired', release },
      });
      expect(
        await Effect.runPromise(getSystemSpec(getInstanceSystemId(), release)),
      ).toEqual(historical);
    }
    expect(await Effect.runPromise(Effect.flip(aggregateRead))).toMatchObject({
      code: 'owner-release-retired',
    });
    expect(await Effect.runPromise(Effect.flip(serviceRead))).toMatchObject({
      code: 'owner-release-retired',
    });

    const actor = await (
      await gateway.aggregate(aggregateAddress)
    ).authenticate(viewerIdentity);
    const operator = await (
      await gateway.service(serviceAddress)
    ).admit({ ...operatorAddress, credentials: { passcode: '2468' } });
    const aggregateSession = await actor.openSession(viewerRequest);
    const serviceSession = await operator.authorize(operatorRequest);
    const retired = {
      _tag: 'Failure',
      failure: { code: 'owner-release-retired' },
    };
    expect(
      (await aggregateSession.getSnapshot(snapshot())).result,
    ).toMatchObject(retired);
    expect((await serviceSession.getSnapshot(snapshot())).result).toMatchObject(
      retired,
    );
  });

  it('binds the scheduled Aggregate contract without granting System execution', async () => {
    const schedule =
      aggregateExpiry1.commandSchedules.expireScheduledReservation;
    expect(schedule.contract).toBe(
      agentAccount.scheduled.expireScheduledReservation,
    );
    expect(agentAccount.contracts).not.toHaveProperty(
      'expireScheduledReservation',
    );
    await initializeApi();
    const aggregateId = 'acc_schedule';
    const chain = aggregateChain(aggregateId, agentAccount.name);
    const before = await aggregateProgress(chain);
    const denied = await chain.admitDirectCommand({
      command: {
        origin: 'direct',
        aggregateId,
        aggregateName: agentAccount.name,
        aggregateVersion: 1,
        commandName: 'expireScheduledReservation',
        contractVersion: 1,
        payload: '{"resourceId":"arv_one","dueAt":120}',
      },
    });
    expect(denied.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'command-admission-grant-invalid' },
    });
    expect(await aggregateProgress(chain)).toEqual(before);
  });

  const outcomeKeys = {
    Success: ['_tag', 'finalizedAt', 'success'],
    Failure: ['_tag', 'failure', 'finalizedAt'],
  };
  const aggregateId = 'acc_outcomes';
  const uuidV7 =
    '[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
  it('allocates fresh ordered IDs on successful and refused Aggregate executions', async () => {
    const api = await initializeApi();
    const reservationId = 'arv_outcome';
    const change = {
      aggregateId,
      contractName: 'changeAggregateReservation',
    } as const;
    await Effect.runPromise(
      api.executeSystemAggregateCommand(agentAccount, {
        ...change,
        payload: {
          reservationId,
          expiresAt: 4_102_444_800_000,
          action: 'create',
        },
      }),
    );
    for (const [execution, result] of [
      [
        api.executeSystemAggregateCommand(agentAccount, {
          ...change,
          payload: {
            reservationId,
            expiresAt: 4_102_444_801_000,
            action: 'update',
          },
        }),
        { _tag: 'Success' },
      ],
      [
        api.executeSystemAggregateCommand(agentAccount, {
          ...change,
          payload: {
            reservationId: 'arv_missing',
            expiresAt: 4_102_444_801_000,
            action: 'update',
          },
        }),
        { _tag: 'Failure', failure: { code: 'operation-row-not-found' } },
      ],
    ] as const) {
      const outcome = await Effect.runPromise(execution);
      expect(outcome).toMatchObject({
        ...result,
        finalizedAt: expect.any(Date),
      });
      expect(Object.keys(outcome).sort()).toEqual(outcomeKeys[result._tag]);
      await expect
        .poll(() => Date.now())
        .toBeGreaterThan(outcome.finalizedAt.getTime());
      const repeated = await Effect.runPromise(execution);
      expect(repeated).toEqual({
        ...outcome,
        finalizedAt: repeated.finalizedAt,
      });
      expect(repeated.finalizedAt.getTime()).toBeGreaterThan(
        outcome.finalizedAt.getTime(),
      );
    }

    const chain = aggregateChain(aggregateId, agentAccount.name);
    const ids = [];
    for (const aggregateIndex of [1, 2, 3, 4, 5]) {
      const command = await Effect.runPromise(
        readRpcEnvelope(await chain.getAggregateCommand({ aggregateIndex })),
      );
      expect(command?.id).toMatch(
        new RegExp(`^cmd_agent-account_${uuidV7}$`, 'u'),
      );
      ids.push(command?.id);
    }
    expect(ids).toEqual([...new Set(ids)].sort());
  });

  it('allocates fresh ordered IDs on successful and refused Service executions', async () => {
    await initializeApi();
    const fetch = routeHttp();
    const api = makeSystemApi({ url, secretKey: 'sk_dev' });
    const bound = api.getServiceApi(service);
    const facts = {
      identity: { userId: 'alice' },
      claims: { department: 'finance' },
    };
    const operator = bound.actors.operator(facts);
    expect(fetch).not.toHaveBeenCalled();
    for (const [execution, result] of [
      [
        operator.performReservationWork({
          reservationId: 'rsv_outcome',
          expiresAt: 10_000,
          mode: 'noop',
        }),
        { _tag: 'Success' },
      ],
      [
        bound.createReservation({
          reservationId: 'rsv_refused',
          expiresAt: -2,
        }),
        { _tag: 'Failure', failure: { code: 'reservation-create-refused' } },
      ],
    ] as const) {
      const outcome = await Effect.runPromise(execution);
      expect(outcome).toMatchObject({
        ...result,
        finalizedAt: expect.any(Date),
      });
      expect(Object.keys(outcome).sort()).toEqual(outcomeKeys[result._tag]);
      await expect
        .poll(() => Date.now())
        .toBeGreaterThan(outcome.finalizedAt.getTime());
      const repeated = await Effect.runPromise(execution);
      expect(repeated).toEqual({
        ...outcome,
        finalizedAt: repeated.finalizedAt,
      });
      expect(repeated.finalizedAt.getTime()).toBeGreaterThan(
        outcome.finalizedAt.getTime(),
      );
    }

    const chain = serviceChain();
    const ids = [];
    for (const serviceIndex of [1, 2, 3, 4]) {
      const command = await Effect.runPromise(
        readRpcEnvelope(await chain.getServiceCommand({ serviceIndex })),
      );
      expect(command?.id).toMatch(
        new RegExp(`^cmd_reservations_${uuidV7}$`, 'u'),
      );
      expect(command?.origin).toBe('direct');
      if (serviceIndex <= 2) {
        expect(command).toMatchObject({
          actorName: 'operator',
          actorVersion: 1,
          claims: facts,
        });
      } else {
        expect(command).not.toHaveProperty('actorName');
        expect(command).not.toHaveProperty('actorVersion');
        expect(command).not.toHaveProperty('claims');
      }
      expect(command).not.toHaveProperty('nodeId');
      ids.push(command?.id);
    }
    expect(ids).toEqual([...new Set(ids)].sort());
  });
  const reservationInput = {
    reservationId: 'rsv_private',
    expiresAt: 100,
  } as const;
  const operatorFacts = {
    identity: { userId: 'alice' },
    claims: { department: 'finance' },
  };
  const trustedApi = makeSystemApi({ url, secretKey: 'sk_dev' }).getServiceApi(
    service,
  );
  const publicApi = makeSystemApi({ url, secretKey: 'pk_dev' }).getServiceApi(
    service,
  );
  it.each([
    ['a public key with System', publicApi, 'publishable-key-not-allowed'],
    [
      'a public key with an operator',
      publicApi.actors.operator(operatorFacts),
      'publishable-key-not-allowed',
    ],
    [
      'expired facts',
      trustedApi.actors.operator({ ...operatorFacts, expiresAt: 0 }),
      'session-access-expired',
    ],
    [
      'a revoked operator',
      trustedApi.actors.operator({
        ...operatorFacts,
        identity: { userId: 'refused' },
      }),
      'session-access-revoked',
    ],
  ] as const)(
    'rejects %s before Service admission',
    async (_, caller, code) => {
      await initializeApi();
      routeHttp();
      const chain = serviceChain();
      const before = await serviceProgress(chain);
      const failure = await Effect.runPromise(
        caller.createReservation(reservationInput).pipe(Effect.flip),
      );
      expect(failure).toMatchObject({ code });
      expect(await serviceProgress(chain)).toEqual(before);
    },
  );

  it('rejects undeclared Service claims at the RPC boundary without advancing admission', async () => {
    await initializeApi();
    const chain = serviceChain();
    const before = await serviceProgress(chain);
    const invalid = await new SystemApi(
      getInstanceSystemId(),
    ).executeServiceCommand({
      traceContext: null,
      args: [
        {
          command: {
            serviceName: 'reservations',
            serviceVersion: 1,
            commandName: 'createReservation',
            contractVersion: 1,
            actorName: 'operator',
            actorVersion: 1,
            origin: 'direct',
            claims: {
              ...operatorFacts,
              claims: { ...operatorFacts.claims, admin: true },
            },
            payload: JSON.stringify(reservationInput),
          },
        },
      ],
    });
    expect(invalid.result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'service-command-claims-invalid' },
    });
    expect(await serviceProgress(chain)).toEqual(before);
  });

  it('returns a finalized Service guard refusal and creates no reservation', async () => {
    await initializeApi();
    routeHttp();
    const observer = trustedApi.actors.operator({
      ...operatorFacts,
      claims: { department: 'audit' },
    });
    const refused = await Effect.runPromise(
      observer.createReservation(reservationInput),
    );
    expect(refused).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'actor-guard-failed' },
      finalizedAt: expect.any(Date),
    });
    expect(
      await Effect.runPromise(trustedApi.queries.countReservations('all')),
    ).toEqual(emptyReservations);
  });

  it('binds the customer on a direct-only Service grant without authenticating credentials', async () => {
    await initializeApi();
    const fetch = routeHttp();
    const facts = { identity: { userId: 'alice' }, claims: {} };
    const customer = trustedApi.actors.customer(facts);
    const payload = { expiresAt: 60_000 } as const;
    // @ts-expect-error Even the correct booking identity belongs to the Actor.
    const forged = customer.reserveSeat({ ...payload, bookedBy: 'alice' });
    expect(await Effect.runPromise(forged.pipe(Effect.flip))).toMatchObject({
      code: 'actor-protected-payload-field',
    });
    expect(fetch).not.toHaveBeenCalled();
    const outcome = await Effect.runPromise(customer.reserveSeat(payload));
    expect(outcome._tag).toBe('Success');
    const admitted = await Effect.runPromise(
      readRpcEnvelope(
        await serviceChain().getServiceCommand({ serviceIndex: 1 }),
      ),
    );
    expect(admitted).toMatchObject({
      commandName: 'reserveSeat',
      actorName: 'customer',
      actorVersion: 1,
      origin: 'direct',
      claims: facts,
      outcome,
    });
    assert(admitted && admitted.origin === 'direct');
    expect(JSON.parse(admitted.payload!)).toEqual({
      ...payload,
      bookedBy: 'alice',
    });
    expect(
      await Effect.runPromise(trustedApi.queries.countReservations('all')),
    ).toMatchObject({
      _tag: 'Success',
      success: { count: 1 },
    });
  });

  it('identifies a failed wait when execution loses access to a dependency after admission', async () => {
    await initializeApi();
    const fetch = routeHttp();
    const chain = serviceChain();
    const api = makeSystemApi({ url, secretKey: 'sk_dev' }).getServiceApi(
      service,
    );
    const operator = api.actors.operator({
      identity: { userId: 'alice' },
      claims: { department: 'finance' },
    });
    const outage = await runInDurableObject(chain, instance =>
      vi
        .spyOn(instance.executeCommandOutbox, 'drain')
        .mockReturnValue(
          Effect.fail(makeZerospinError('session-access-unavailable')),
        ),
    );
    try {
      const failure = await Effect.runPromise(
        operator
          .createReservation({
            reservationId: 'rsv_wait',
            expiresAt: 100,
          })
          .pipe(Effect.flip),
      );
      expect(failure).toMatchObject({ code: 'command-wait-failed' });
      expect(fetch).toHaveBeenCalledTimes(1);
    } finally {
      outage.mockRestore();
    }
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    expect(
      (await chain.getServiceCommand({ serviceIndex: 1 })).result,
    ).toMatchObject({
      success: { outcome: { _tag: 'Success' } },
    });
    expect((await chain.getServiceCommand({ serviceIndex: 2 })).result).toEqual(
      { _tag: 'Success', success: null },
    );
  });

  it('reports a lost reply without resubmission and allocates a fresh ID on the next call', async () => {
    await initializeApi();
    const chain = serviceChain();
    const fetch = routeHttp().mockImplementationOnce(async (input, init) => {
      const reply = await SELF.fetch(input, init);
      await reply.text();
      throw new Error('lost reply');
    });
    const reservations = makeSystemApi({
      url,
      secretKey: 'sk_dev',
    }).getServiceApi(service);
    const payload = {
      reservationId: 'rsv_ambiguous',
      expiresAt: 10_000,
      mode: 'noop',
    } as const;
    const failure = await Effect.runPromise(
      reservations.performReservationWork(payload).pipe(Effect.flip),
    );
    expect(failure).toMatchObject({ code: 'command-admission-uncertain' });
    expect(fetch).toHaveBeenCalledTimes(1);
    const first = await Effect.runPromise(
      readRpcEnvelope(await chain.getServiceCommand({ serviceIndex: 1 })),
    );
    expect((await chain.getServiceCommand({ serviceIndex: 2 })).result).toEqual(
      { _tag: 'Success', success: null },
    );
    const result = await Effect.runPromise(
      reservations.performReservationWork(payload),
    );
    expect(result._tag).toBe('Success');
    expect(fetch).toHaveBeenCalledTimes(2);
    const second = await Effect.runPromise(
      readRpcEnvelope(await chain.getServiceCommand({ serviceIndex: 2 })),
    );
    assert(first && first.origin !== 'subscription');
    assert(second && second.origin !== 'subscription');
    expect(first?.outcome?._tag).toBe('Success');
    expect(second?.outcome).toEqual(result);
    expect(second!.id > first!.id).toBe(true);
  });
  it.each([
    {
      case: 'malformed direct Service payload',
      commandName: 'createReservation',
      payload: '{}',
      code: 'decode-command-payload-failed',
    },
    {
      case: 'Actor-only command submitted as System',
      commandName: 'reserveSeat',
      payload: JSON.stringify({ expiresAt: 60_000, bookedBy: 'alice' }),
      code: 'command-admission-grant-invalid',
    },
  ])(
    'does not allocate a Service admission position for $case',
    async ({ commandName, payload, code }) => {
      await initializeApi();
      const chain = serviceChain();
      const before = await serviceProgress(chain);
      const { result } = await chain.admitDirectCommand({
        command: {
          ...reservations,
          commandName,
          contractVersion: 1,
          payload,
          origin: 'direct',
        },
      });
      expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
      expect(await serviceProgress(chain)).toEqual(before);
    },
  );

  const aggregateProgress = async (
    chain: ReturnType<typeof aggregateChain>,
  ) => {
    await chain.awaitStartup();
    return runInDurableObject(chain, ({ db, schema }) => ({
      progress: db.select().from(schema.commandProgress).get(),
      commands: db.select().from(schema.commands).all(),
    }));
  };
  const serviceProgress = (chain: ReturnType<typeof serviceChain>) =>
    runInDurableObject(chain, ({ db, schema }) => ({
      progress: db.select().from(schema.admissionPosition).get(),
      compacted: db.select().from(schema.finalizedPosition).get(),
      commands: db.select().from(schema.commands).all(),
    }));
  it('resumes Aggregate UUIDv7 admission after compaction, eviction and an interrupted append', async () => {
    await initializeApi();
    const chain = aggregateChain('acc_restart');
    const command = {
      origin: 'direct' as const,
      contractVersion: 1,
      ...account,
      aggregateId: 'acc_restart',
      commandName: 'expireAggregateReservation',
      payload: JSON.stringify({ reservationId: 'arv_expired' }),
    };
    const first = await Effect.runPromise(
      readRpcEnvelope(await chain.admitDirectCommand({ command })),
    );
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    await expect
      .poll(async () => {
        await chain.onAlarm();
        return aggregateProgress(chain);
      })
      .toMatchObject({ progress: { compactedThroughIndex: 1 } });
    await evictDurableObject(chain);
    const before = await aggregateProgress(chain);
    expect(before).toMatchObject({
      progress: { admittedThroughIndex: 1, lastUuidV7: first.id.slice(-36) },
      commands: [],
    });
    await runInDurableObject(chain, ({ db }) => {
      expect(() =>
        db.transaction(tx => {
          expect(
            Effect.runSync(appendAggregateCommand(tx, command)).aggregateIndex,
          ).toBe(2);
          throw new Error('interrupt append');
        }),
      ).toThrow('interrupt append');
    });
    expect(await aggregateProgress(chain)).toEqual(before);
    const second = await Effect.runPromise(
      readRpcEnvelope(await chain.admitDirectCommand({ command })),
    );
    expect(second.id > first.id).toBe(true);
    expect(await aggregateProgress(chain)).toMatchObject({
      progress: { admittedThroughIndex: 2, lastUuidV7: second.id.slice(-36) },
    });
  });
  it('resumes Service UUIDv7 admission after compaction, eviction and an interrupted append', async () => {
    await initializeApi();
    const chain = serviceChain();
    const command = {
      origin: 'direct' as const,
      contractVersion: 1,
      ...reservations,
      commandName: 'performReservationWork',
      payload: JSON.stringify({
        reservationId: 'rsv_restart',
        expiresAt: 60_000,
        mode: 'noop',
      }),
    };
    const first = await Effect.runPromise(
      readRpcEnvelope(await chain.admitDirectCommand({ command })),
    );
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    await expect
      .poll(async () => {
        await chain.onAlarm();
        return serviceProgress(chain);
      })
      .toMatchObject({ compacted: { compactedThroughIndex: 1 } });
    await evictDurableObject(chain);
    const before = await serviceProgress(chain);
    expect(before).toMatchObject({
      progress: { lastIndex: 1, lastUuidV7: first.id.slice(-36) },
      commands: [],
    });
    await runInDurableObject(chain, ({ db }) => {
      expect(() =>
        db.transaction(tx => {
          expect(
            Effect.runSync(appendServiceCommand(tx, command)).serviceIndex,
          ).toBe(2);
          throw new Error('interrupt append');
        }),
      ).toThrow('interrupt append');
    });
    expect(await serviceProgress(chain)).toEqual(before);
    const second = await Effect.runPromise(
      readRpcEnvelope(await chain.admitDirectCommand({ command })),
    );
    expect(second.id > first.id).toBe(true);
    expect(await serviceProgress(chain)).toMatchObject({
      progress: { lastIndex: 2, lastUuidV7: second.id.slice(-36) },
    });
  });

  it('refuses undeclared fields on a zero-field System command before admission', async () => {
    await initializeApi();
    const api = new SystemApi(getInstanceSystemId());
    const owner = aggregateChain('acc_empty');
    const before = await aggregateProgress(owner);
    const { result } = await api.executeSystemAggregateCommand({
      traceContext: null,
      args: [
        {
          command: {
            ...account,
            aggregateId: 'acc_empty',
            origin: 'direct',
            commandName: 'requestCount',
            contractVersion: 1,
            payload: '{"unexpected":true}',
          },
        },
      ],
    });
    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'aggregate-chain-command-invalid' },
    });
    expect(await aggregateProgress(owner)).toEqual(before);
  });

  const invalidProvenance = [
    {
      origin: 'direct',
      id: 'cmd_admin_rejection',
    },
    { origin: 'direct', actorName: 'viewer', actorVersion: 1 },
    { origin: 'direct', claims: { identity: { userId: 'one' }, claims: {} } },
    { origin: 'scheduled', agentName: 'expiry', agentVersion: 1, pushIndex: 1 },
    { origin: 'continuation', sourceIndex: 1, operationIndex: 0 },
    {
      origin: 'direct',
      sourceIndex: 1,
      operationIndex: 0,
    },
  ];
  const invalid = {
    _tag: 'Failure',
    failure: { code: 'system-api-arguments-invalid' },
  };

  it.each(invalidProvenance)(
    'rejects Aggregate administrative command provenance %j before allocation',
    async provenance => {
      await initializeApi();
      const api = new SystemApi(getInstanceSystemId());
      const owner = aggregateChain('acc_admin');
      const before = await aggregateProgress(owner);

      const command = {
        ...provenance,
        contractVersion: 1,
        ...account,
        aggregateId: 'acc_admin',
        commandName: 'requestCount',
        payload: '{}',
      };
      const { result } = await Reflect.apply(
        api.executeSystemAggregateCommand,
        api,
        [{ args: [{ command }], traceContext: null }],
      );
      expect(result).toMatchObject(invalid);
      expect(await aggregateProgress(owner)).toEqual(before);
    },
  );
  it.each(invalidProvenance)(
    'rejects Service administrative command provenance %j before allocation',
    async provenance => {
      await initializeApi();
      const api = new SystemApi(getInstanceSystemId());

      const chain = serviceChain();
      const before = await serviceProgress(chain);
      const command = {
        ...provenance,
        contractVersion: 1,
        ...reservations,
        commandName: 'createReservation',
        payload: JSON.stringify({
          reservationId: 'rsv_forbidden',
          expiresAt: 1,
        }),
      };
      const { result } = await Reflect.apply(api.executeServiceCommand, api, [
        { args: [{ command }], traceContext: null },
      ]);
      expect(result).toMatchObject(invalid);
      expect(await serviceProgress(chain)).toEqual(before);
    },
  );
  function spyOnHealthcheck() {
    const inheritedHealthcheck = SystemApi.prototype.healthcheck;
    // Keep the inherited production method immutable and the temporary test shadow removable.
    Object.defineProperty(SystemApi.prototype, 'healthcheck', {
      value: inheritedHealthcheck,
      configurable: true,
      writable: true,
    });

    return vi.spyOn(SystemApi.prototype, 'healthcheck');
  }
  it.effect('retains linked telemetry from the native API', () =>
    Effect.gen(function* () {
      const api = getNativeSystemApi('sys_native');
      const healthcheck = spyOnHealthcheck();
      const link: ISpanLinkRecord = {
        linkId: 'lnk_native',
        traceId: 'trc_11111111111111111111111111111111',
        spanId: 'spn_1111111111111111',
        priorTraceId: 'trc_22222222222222222222222222222222',
        priorSpanId: 'spn_2222222222222222',
        kind: 'causedBy',
      };
      healthcheck.mockResolvedValueOnce({
        result: { _tag: 'Success', success: 'native-ok' },
        link,
      });
      const captured = yield* captureTelemetry(
        api.healthcheck().pipe(Effect.withSpan('native-read')),
      );
      expect(captured.exit).toEqual(Exit.succeed('native-ok'));
      expect(captured.telemetry.links).toContainEqual(link);
      expect(healthcheck.mock.calls[0]?.[0].traceContext).toMatchObject({
        traceId: expect.stringMatching(/^trc_/),
        parentSpanId: expect.stringMatching(/^spn_/),
      });
    }),
  );
  it.effect('distinguishes a lost native invocation', () =>
    Effect.gen(function* () {
      const api = getNativeSystemApi('sys_native');
      spyOnHealthcheck().mockRejectedValueOnce(
        new Error('Native invocation lost'),
      );
      expect(yield* api.healthcheck().pipe(Effect.flip)).toMatchObject({
        code: 'rpc-invocation-failed',
      });
    }),
  );
  it.effect('refuses an invalid link even with a successful result', () =>
    Effect.gen(function* () {
      const api = getNativeSystemApi('sys_native');
      spyOnHealthcheck().mockResolvedValueOnce(
        JSON.parse(
          '{"result":{"_tag":"Success","success":"ignored"},"link":{"invalid":true}}',
        ),
      );
      expect(yield* api.healthcheck().pipe(Effect.flip)).toMatchObject({
        code: 'rpc-invalid-response',
      });
    }),
  );
});

// Pause the Actor Chain's access check, after AggregateChain verifies Node ownership.
function pauseAccessCheck(reply: 'refuse' | 'grant' | 'recheck' = 'recheck') {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const authorize = access.requireSessionAccess;
  const wait = Effect.promise(() => {
    started.resolve();
    return release.promise;
  });
  vi.spyOn(access, 'requireSessionAccess').mockImplementationOnce(props => {
    // A successful decision can become stale in transit back to the Chain.
    if (reply === 'grant') return authorize(props).pipe(Effect.tap(() => wait));
    return wait.pipe(
      Effect.andThen(() =>
        reply === 'refuse'
          ? Effect.fail(makeZerospinError('session-access-revoked'))
          : authorize(props),
      ),
    );
  });
  return { started: started.promise, release: release.resolve };
}
const describeHolder = isWorkerdProject('native-system-api-aggregate')
  ? describe
  : describeSystem;
describeHolder?.('Account holder access', () => {
  beforeEach(async () => {
    if (isWorkerdProject('native-system-api')) {
      expect(
        (await env.SYSTEM_REPO.getByName('system').registerSystemSpec({ spec }))
          .result._tag,
      ).toBe('Success');
    }
  });
  const aggregateId = 'acc_access';
  const userId = 'arv_carol';
  const actor = system.aggregates.account.releases[1].actors.holder;
  const definition = {
    ...account,
    actorName: actor.name,
    actorVersion: actor.version,
  };
  const aggregateSessionLock = makeAggregateSessionLock({
    identity: actor.authentication.identity,
    ...definition,
    sessionName: 'reader',
    claimsSchema: actor.claimsSchema,
    models: actor.exposedModels,
    modelNames: Object.keys(actor.exposedModels),
    contracts: actor.contracts,
  });

  const request = { sessionName: 'reader', aggregateSessionLock };
  const change = {
    ...account,
    aggregateId,
    origin: 'direct' as const,
    commandName: 'changeAggregateReservation',
    contractVersion: 1,
  };
  const grant = {
    ...change,
    aggregateVersion: 2,
    payload: JSON.stringify({
      reservationId: userId,
      action: 'create',
      expiresAt: 1,
    }),
  };
  const holderKey = () => ({
    systemId: getInstanceSystemId(),
    ...definition,
    aggregateId,
    identity: { userId },
  });
  const credentials = { aggregateId, credentials: { userId } };
  const api = () =>
    new AggregateApi({ systemName: system.name, ...definition });
  aggregateTest('waits for a cross-release grant to enroll', async () => {
    const source = aggregateChain(aggregateId);
    const projection = Effect.runSync(
      AggregateActorVersionRepo.getRepo({ key: holderKey() }),
    );
    const identity = await api().authenticate(credentials);
    const enrollment = vi.spyOn(
      AggregateActorVersionRepo.prototype,
      'onRepoStartup',
    );
    const wrongUser = await identity.openSession({
      ...request,
      expectedClaims: { aggregateId, identity: { userId: 'arv_alice' } },
    });
    expect(
      (await wrongUser.createWebSocketTicket(ticketRequest)).result,
    ).toMatchObject({
      failure: { code: 'session-claims-mismatch' },
    });
    const initial = await identity.openSession(request);
    expect(
      (await initial.createWebSocketTicket(ticketRequest)).result,
    ).toMatchObject(denied);

    expect((await initial.getSnapshot(snapshot())).result).toMatchObject(
      denied,
    );
    expect(enrollment).not.toHaveBeenCalled();
    await source.admitDirectCommand({ command: grant });
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const first = await identity.openSession(request);
    expect((await first.createWebSocketTicket(ticketRequest)).result._tag).toBe(
      'Success',
    );
    await projection.awaitStartup();
    expect(enrollment).toHaveBeenCalled();
  });

  type IIdentity = Awaited<ReturnType<AggregateApi['authenticate']>>;
  async function readHolderCheckpoint(
    session: Awaited<ReturnType<IIdentity['openSession']>>,
  ) {
    const nodeId = 'node_holder';
    await expect
      .poll(async () => (await session.getSnapshot(snapshot(nodeId))).result)
      .toMatchObject({ success: { aggregateIndex: 1 } });
    const { result } = await session.getSnapshot(snapshot(nodeId));
    if (result._tag === 'Failure') throw result.failure;
    const { aggregateIndex, dispositionChainHash } = result.success;
    return {
      type: 'resume',
      nodeId,
      outcomeIndex: 0,
      aggregateIndex,
      dispositionChainHash,
    };
  }
  systemTest('withholds the checkpoint on an access outage', async () => {
    const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
    const source = aggregateChain(aggregateId);
    const identity = await api().authenticate(credentials);
    await source.admitDirectCommand({ command: grant });
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const session = await identity.openSession(request);
    const resume = await readHolderCheckpoint(session);
    const held = await connectLegacyActorSocket(
      systemRepo,
      await session.createWebSocketTicket(ticketRequest),
    );
    vi.spyOn(access, 'requireSessionAccess').mockReturnValue(
      Effect.fail(makeZerospinError('session-access-unavailable')),
    );
    held.socket.send(
      JSON.stringify({
        ...resume,
        dispositionChainHash: genesisDispositionChainHash(),
      }),
    );
    await expect
      .poll(() => held.closed.at(0))
      .toEqual({ code: 1011, reason: 'session-access-unavailable' });
    expect(held.frames.at(-1)?.type).toBe('ready');
    expect((await session.getSnapshot(snapshot())).result).toMatchObject(
      unavailable,
    );
  });

  systemTest('ignores a refusal for a replaced user', async () => {
    const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
    const source = aggregateChain(aggregateId);
    const history = Effect.runSync(
      getAggregateActorChain({ key: holderKey() }),
    );
    const identity = await api().authenticate(credentials);
    await source.admitDirectCommand({ command: grant });
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const first = await identity.openSession(request);
    const checkpoint = await readHolderCheckpoint(first);
    expect(checkpoint.aggregateIndex).toBe(1);
    const resume = JSON.stringify(checkpoint);
    const secondSession = await identity.openSession(request);
    const replaced = await connectLegacyActorSocket(
      systemRepo,
      await secondSession.createWebSocketTicket(ticketRequest),
    );
    const resumeSettled = Promise.withResolvers<void>();
    const dispatch = AggregateActorChain.prototype.onMessage;
    vi.spyOn(AggregateActorChain.prototype, 'onMessage').mockImplementationOnce(
      async function (this: AggregateActorChain, connection, message) {
        await dispatch.call(this, connection, message);
        resumeSettled.resolve();
      },
    );

    const check = pauseAccessCheck('refuse');
    replaced.socket.send(resume);
    await runInDurableObject(history, () => check.started);
    await runInDurableObject(history, instance => {
      const [connection] = instance.getConnections<IState>();
      const state = connection?.state;
      if (!connection || state?.phase !== 'replaying') {
        expect.fail('Expected paused resume');
      }
      connection.setState({
        ...state,
        claims: { ...state.claims, identity: { userId: 'arv_other' } },
      });
    });
    await runInDurableObject(history, () => check.release());
    await runInDurableObject(history, () => resumeSettled.promise);
    expect(replaced.closed).toEqual([]);
    expect(replaced.frames.at(-1)?.type).toBe('ready');
    replaced.socket.close();
  });
  aggregateTest('retries open and resume after replay fails', async () => {
    const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
    const source = aggregateChain(aggregateId);
    const identity = await api().authenticate(credentials);
    await source.admitDirectCommand({ command: grant });
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const first = await identity.openSession(request);
    const checkpoint = await readHolderCheckpoint(first);
    expect(checkpoint.aggregateIndex).toBe(1);
    const resume = JSON.stringify(checkpoint);
    async function connect() {
      const { result } = await first.createWebSocketTicket(ticketRequest);
      if (result._tag === 'Failure') throw result.failure;
      return observeSocket(
        await systemRepo.fetch(
          `https://tickets.example/ws-aggregate-session-commands?ticket=${result.success.ticket}`,
          { headers: { Upgrade: 'websocket' } },
        ),
      );
    }
    const interrupted = await connect();
    const timeout = await Effect.runPromise(
      makeWorkerRpcEnvelope(
        Effect.fail(makeZerospinError('aggregate-replay-adapter-timeout')),
      ),
    );
    const replay =
      AggregateVersionRepo.prototype.replayCommandsFanoutSubscriber;
    const outage = vi
      .spyOn(AggregateVersionRepo.prototype, 'replayCommandsFanoutSubscriber')
      .mockImplementation(function (this: AggregateVersionRepo, key) {
        const subscriber = replay.call(this, key);
        vi.spyOn(subscriber, 'catchup').mockResolvedValue(timeout);
        return subscriber;
      });
    const blocked = await identity.openSession(request);
    expect(
      (await blocked.createWebSocketTicket(ticketRequest)).result,
    ).toMatchObject(unavailable);
    interrupted.socket.send(resume);
    await expect
      .poll(() => interrupted.closed.at(0))
      .toEqual({
        code: 1011,
        reason: 'session-access-unavailable',
      });
    expect(interrupted.frames.at(-1)?.type).toBe('ready');
    outage.mockRestore();

    const { socket, frames } = await connect();
    socket.send(resume);
    socket.send(
      JSON.stringify({
        type: 'readResourceChanges',
        request: { afterIndex: null },
      }),
    );
    await expect
      .poll(() => frames.at(-1))
      .toMatchObject({
        type: 'resourcePage',
        page: { checkpoint: { aggregateIndex: 1 } },
      });

    socket.close();
  });
  systemTest(
    'rechecks snapshots and replay on revocation',
    async () => {
      const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
      const source = aggregateChain(aggregateId);
      const history = Effect.runSync(
        getAggregateActorChain({ key: holderKey() }),
      );
      const identity = await api().authenticate(credentials);
      await source.admitDirectCommand({ command: grant });
      expect((await source.executeCommandsThrough(1)).result._tag).toBe(
        'Success',
      );
      const first = await identity.openSession(request);
      const checkpoint = await readHolderCheckpoint(first);
      expect(checkpoint.aggregateIndex).toBe(1);
      const resume = JSON.stringify(checkpoint);
      const issued = (await first.createWebSocketTicket(ticketRequest)).result;
      if (issued._tag !== 'Success') {
        expect.fail('Expected Actor access');
      }

      const { socket, frames, closed } = await connectLegacyActorSocket(
        systemRepo,
        await first.createWebSocketTicket(ticketRequest),
      );
      socket.send(resume);
      await expect.poll(() => frames.at(-1)?.type).toBe('replay-complete');
      const lagging = await connectLegacyActorSocket(
        systemRepo,
        await first.createWebSocketTicket(ticketRequest),
      );
      const replay = pauseAccessCheck();
      const releaseSnapshot = Promise.withResolvers<void>();
      let check: ReturnType<typeof pauseAccessCheck> | undefined;
      try {
        lagging.socket.send(resume);
        await runInDurableObject(history, () => replay.started);
        // Hold the previous live attachment's refusal across a fresh resume.
        const deliverySettled = Promise.withResolvers<void>();
        const flush = delivery.flush;
        vi.spyOn(delivery, 'flush').mockImplementationOnce(props =>
          flush(props).pipe(
            Effect.ensuring(Effect.sync(() => deliverySettled.resolve())),
          ),
        );
        check = pauseAccessCheck('refuse');
        await source.admitDirectCommand({
          command: {
            ...change,
            payload: JSON.stringify({
              reservationId: 'arv_earlier',
              action: 'create',
              expiresAt: 2,
            }),
          },
        });
        expect((await source.executeCommandsThrough(2)).result._tag).toBe(
          'Success',
        );
        await runInDurableObject(history, () => check?.started);
        socket.send(resume);
        await expect
          .poll(() => frames.at(-1))
          .toMatchObject({
            type: 'replay-complete',
            aggregateIndex: 2,
          });
        await runInDurableObject(history, () => check?.release());
        await runInDurableObject(history, () => deliverySettled.promise);
        await runInDurableObject(history, instance => {
          expect(
            Array.from(instance.getConnections<IState>()).some(
              connection => connection.state?.phase === 'live',
            ),
          ).toBe(true);
        });
        expect(closed).toEqual([]);

        // Revoke after the snapshot is fixed but before its access check.
        const register = AggregateChain.prototype.registerNode;
        const snapshotCaptured = Promise.withResolvers<void>();
        vi.spyOn(
          AggregateChain.prototype,
          'registerNode',
        ).mockImplementationOnce(async function (this: AggregateChain, props) {
          snapshotCaptured.resolve();
          await releaseSnapshot.promise;
          return register.call(this, props);
        });
        const checkedSnapshot = first.getSnapshot(snapshot('node_holder'));
        await runInDurableObject(source, () => snapshotCaptured.promise);
        await source.admitDirectCommand({
          command: {
            ...change,
            aggregateVersion: 2,
            payload: JSON.stringify({
              reservationId: 'arv_carol',
              action: 'delete',
              expiresAt: 0,
            }),
          },
        });
        expect((await source.executeCommandsThrough(3)).result._tag).toBe(
          'Success',
        );
        expect(
          (await first.createWebSocketTicket(ticketRequest)).result,
        ).toMatchObject(denied);
        await runInDurableObject(source, () => releaseSnapshot.resolve());
        expect((await checkedSnapshot).result).toMatchObject(denied);
        await runInDurableObject(history, () => replay.release());
        await expect.poll(() => lagging.closed.at(0)).toEqual(revokedSocket);
        await expect.poll(() => closed.at(0)).toEqual(revokedSocket);
        const refused = await systemRepo.fetch(
          new Request(
            `https://tickets.example/ws-aggregate-session-commands?ticket=${issued.success.ticket}`,
            { headers: { Upgrade: 'websocket' } },
          ),
        );
        expect(refused.status).toBe(401);
        const revoked = await identity.openSession(request);
        expect(
          (await revoked.createWebSocketTicket(ticketRequest)).result,
        ).toMatchObject(denied);
        await source.admitDirectCommand({
          command: {
            ...change,
            aggregateVersion: 2,
            payload: JSON.stringify({
              reservationId: 'arv_during',
              action: 'create',
              expiresAt: 4,
            }),
          },
        });

        expect(
          (await source.admitDirectCommand({ command: grant })).result._tag,
        ).toBe('Success');
        expect((await source.executeCommandsThrough(5)).result._tag).toBe(
          'Success',
        );
        // Both a retained capability and a new open see restored access.
        const fresh = await identity.openSession(request);
        expect(
          (await first.createWebSocketTicket(ticketRequest)).result._tag,
        ).toBe('Success');
        await expect
          .poll(
            async () =>
              (
                await fresh.getBrowserCommands({
                  args: [{ aggregateVersion: 1, afterAggregateIndex: 2 }],
                  traceContext: null,
                })
              ).result,
          )
          .toMatchObject({
            success: {
              tip: 5,
              commands: [
                { aggregateIndex: 3 },
                { aggregateIndex: 4 },
                { aggregateIndex: 5 },
              ],
            },
          });
      } finally {
        await runInDurableObject(source, () => releaseSnapshot.resolve());
        await runInDurableObject(history, () => check?.release());
        await runInDurableObject(history, () => replay.release());
      }

      expect(
        frames.flatMap(frame =>
          frame.type === 'commands'
            ? frame.commands.map(command => command.aggregateIndex)
            : [],
        ),
      ).toEqual([2]);
      expect(lagging.frames.filter(frame => frame.type === 'commands')).toEqual(
        [],
      );
    },
    20_000,
  );
});
const ownerSocketRunner = isWorkerdProject('native-system-api-aggregate');
const aggregateSocketTest = ownerSocketRunner ? it : ticketTest;
const aggregateSocketRoutes = ownerSocketRunner
  ? (['self-hosted-owner'] as const)
  : isWorkerdProject('native-system-api-colocated')
    ? (['co-located'] as const)
    : (['self-hosted', 'hosted-dispatch'] as const);

aggregateSocketTest.each(aggregateSocketRoutes)(
  'forwards a spent Aggregate Session admission over the %s route',
  async route => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    const actorClaims = {
      aggregateId: 'acc_forwarded',
      identity: { userId: '雪/../viewer' },
      claims: {},
      projection: {},
      identityBindings: {},
    };
    const legacyChain = vi.spyOn(AggregateActorChain.prototype, 'fetch');
    const actor = await viewerApi().authenticate({
      aggregateId: actorClaims.aggregateId,
      credentials: { userId: actorClaims.identity.userId },
    });
    const session = await actor.openSession(viewerRequest);
    const { result } = await session.createWebSocketTicket(ticketRequest);
    if (result._tag !== 'Success') {
      expect.fail('Expected an authenticated Aggregate Actor ticket');
    }
    const { ticket } = result.success;
    const url = `https://tickets.example/ws-aggregate-session-commands?ticket=${ticket}`;
    const headers = {
      Upgrade: 'websocket',
      'x-zerospin-owner-release':
        '{"aggregateName":"account","aggregateVersion":2}',
      'x-zerospin-admission': 'forged',
      'x-zerospin-system-id': 'caller-system',
      'x-zerospin-origin': 'caller-origin',
      'x-zerospin-claims': 'caller-claims',
      'x-zerospin-producer': 'caller-node',
      'x-zerospin-unissued': 'caller-authority',
    };
    const fetchSessionSocket = (socketUrl: string) =>
      ownerSocketRunner
        ? systemRepo.fetch(new Request(socketUrl, { headers }))
        : SELF.fetch(socketUrl, { headers });
    expect((await fetchSessionSocket(url + '&aggregateVersion=2')).status).toBe(
      400,
    );

    // Use the real release Worker after the hosted routing handoff.
    const forward = vi.fn(async (request: Request) => {
      expect(new URL(request.url).search).toBe('');
      expect(
        Object.fromEntries(
          Array.from(request.headers).filter(([name]) =>
            name.startsWith('x-zerospin-'),
          ),
        ),
      ).toEqual({
        'x-zerospin-owner-release': JSON.stringify(account),
        'x-zerospin-system-id': getInstanceSystemId(),
        'x-zerospin-admission': expect.any(String),
      });
      expect(JSON.parse(request.headers.get('x-zerospin-admission')!)).toEqual({
        ...account,
        kind: 'aggregateActor',
        aggregateId: actorClaims.aggregateId,
        claims: actorClaims,
        nodeId: null,
        aggregateSessionLock: viewerLock,
      });
      const otherRelease =
        env[
          getOwnerReleaseBindingName({
            ...account,
            aggregateVersion: 2,
          })
        ]!;
      expect((await otherRelease.fetch(new Request(request))).status).toBe(409);
      const release = env[getOwnerReleaseBindingName(account)]!;
      const wrongSystem = new Request(request);
      wrongSystem.headers.set('x-zerospin-system-id', 'another-system');
      expect((await release.fetch(wrongSystem)).status).toBe(409);
      return release.fetch(request);
    });
    let socket: WebSocket | null = null;
    let status: number;
    if (route === 'hosted-dispatch') {
      status = await runInDurableObject(
        env.NATIVE_TEST_SYSTEM_REPO.getByName('system'),
        async instance => {
          const response = await withEnv(
            { ...env, ZEROSPIN_HOSTED_INSTANCE_ROUTING: { fetch: forward } },
            () => instance.fetch(new Request(url, { headers })),
          );
          if (!(response instanceof Response)) {
            return expect.fail('Missing upgrade response');
          }
          // The Workerd inspection request cannot itself return a WebSocket.
          response.webSocket?.accept();
          response.webSocket?.close();
          return response.status;
        },
      );
    } else {
      const response = await fetchSessionSocket(url);
      status = response.status;
      socket = response.webSocket;
      socket?.accept();
    }
    expect(status).toBe(101);
    try {
      if (route === 'co-located' || route === 'self-hosted-owner') {
        const repo = Effect.runSync(
          AggregateActorVersionRepo.getRepo({
            key: {
              systemId: getInstanceSystemId(),
              ...viewerAddress,
              aggregateId: actorClaims.aggregateId,
              identity: actorClaims.identity,
            },
          }),
        );
        const inspect = () =>
          runInDurableObject(repo, (_repo, ctx) =>
            ctx.getWebSockets().map(socket => {
              const { generation } = socket.deserializeAttachment();
              return {
                generation,
                admission: ctx.storage.kv.get(
                  'aggregate-session/' + generation,
                ),
              };
            }),
          );
        const attachments = await inspect();
        expect(attachments).toEqual([
          {
            generation: expect.any(String),
            admission: {
              ...account,
              kind: 'aggregateActor',
              aggregateId: actorClaims.aggregateId,
              claims: actorClaims,
              nodeId: null,
              aggregateSessionLock: viewerLock,
            },
          },
        ]);
        await evictDurableObject(repo);
        expect(await inspect()).toEqual(attachments);
      }
      const reused = await fetchSessionSocket(url);
      expect(reused.status).toBe(401);
      expect(await reused.json()).toEqual({
        message: 'WebSocket ticket is invalid or expired',
      });
      expect(legacyChain).not.toHaveBeenCalled();
      expect(forward).toHaveBeenCalledTimes(
        route === 'hosted-dispatch' ? 1 : 0,
      );
    } finally {
      socket?.close();
    }
  },
);

aggregateTest(
  'imports an updated Aggregate resource and a deletion after both were staged on an earlier page',
  async () => {
    const key = {
      systemId: getInstanceSystemId(),
      ...viewerAddress,
      aggregateId: 'acc_import',
      identity: viewerClaims.identity,
    };
    const source = aggregateChain(key.aggregateId);
    const change = {
      ...account,
      aggregateId: key.aggregateId,
      origin: 'direct' as const,
      commandName: 'changeAggregateReservation',
      contractVersion: 1,
    };
    for (let index = 1; index <= 65; index++) {
      const payload = JSON.stringify({
        reservationId: `arv_page${index}`,
        action: 'create',
        expiresAt: 100,
      });
      const { result } = await source.admitDirectCommand({
        command: { ...change, payload },
      });
      expect(result._tag).toBe('Success');
    }
    expect((await source.executeCommandsThrough(65)).result._tag).toBe(
      'Success',
    );
    const actor = Effect.runSync(AggregateActorVersionRepo.getRepo({ key }));
    const identity = await viewerApi().authenticate({
      ...viewerIdentity,
      aggregateId: key.aggregateId,
    });
    const session = await identity.openSession(viewerRequest);
    // Drive one import page at a time while the original commands change the source.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    expect(
      (await session.getSnapshot(snapshot('node_import'))).result,
    ).toMatchObject({
      failure: { code: 'actor-initializing' },
    });
    await runDurableObjectAlarm(actor);
    clock.mockRestore();
    await expect
      .poll(() =>
        runInDurableObject(
          actor,
          ({ db, schema }) =>
            db.select().from(schema.actorEnrollment).get()?.lastIndex,
        ),
      )
      .toBe(64);
    const resources = makeDrizzleSchemaFromTable(agentReservationV1.table);
    const ids: (typeof resources.$inferSelect.id)[] = [
      'arv_page1',
      'arv_page2',
    ];
    await runInDurableObject(actor, ({ db, schema }) => {
      const { resourceChangeIndex } = schema;
      const staged = db
        .select()
        .from(resourceChangeIndex)
        .where(inArray(resourceChangeIndex.resourceId, ids))
        .orderBy(resourceChangeIndex.resourceId)
        .all();
      expect(
        staged.map(row => [
          row.resourceId,
          JSON.parse(row.pendingResource!).expiresAt,
        ]),
      ).toEqual([
        ['arv_page1', 100],
        ['arv_page2', 100],
      ]);
      expect(db.select().from(resources).all()).toEqual([]);
    });

    for (const payload of [
      { reservationId: 'arv_page1', action: 'update', expiresAt: 200 },
      { reservationId: 'arv_page2', action: 'delete', expiresAt: 0 },
    ]) {
      const { result } = await source.admitDirectCommand({
        command: { ...change, payload: JSON.stringify(payload) },
      });
      expect(result._tag).toBe('Success');
    }
    expect((await source.executeCommandsThrough(67)).result._tag).toBe(
      'Success',
    );
    await runDurableObjectAlarm(actor);
    await expect
      .poll(async () => (await actor.getInitializationStatus()).result)
      .toMatchObject({
        success: { status: 'ready' },
      });
    await runInDurableObject(actor, ({ db, schema }) => {
      expect(db.select().from(schema.materializationHead).get()).toMatchObject({
        aggregateIndex: 67,
      });
      expect(db.select().from(resources).all()).toHaveLength(64);
      expect(
        db
          .select({ id: resources.id, expiresAt: resources.expiresAt })
          .from(resources)
          .where(inArray(resources.id, ids))
          .all(),
      ).toEqual([{ id: 'arv_page1', expiresAt: 200 }]);
    });
  },
  20_000,
);

function failDiagnosticDelivery() {
  const batches: ITelemetryBatch[] = [];
  const telemetry = Effect.runSync(
    WorkerTelemetry.pipe(Effect.provide(WorkerTelemetryLive)),
  );
  vi.spyOn(telemetry, 'emit').mockImplementation(({ batch }) => {
    batches.push(batch);
    return Effect.die(new Error('Fixture diagnostic delivery unavailable'));
  });

  return batches;
}

aggregateTest.each([
  [{ actorName: 'unknown' }, 'actor-version-unsupported'],
  [{ actorVersion: 2 }, 'actor-version-unsupported'],
  [{ aggregateVersion: 2 }, 'identity-aggregate-unavailable'],
] as const)(
  'refuses unavailable Aggregate selection %j without reading',
  async (selection, code) => {
    const reads = vi.spyOn(
      AggregateVersionRepo.prototype,
      'readStatelessActorSnapshot',
    );
    const api = new AggregateApi({
      systemName: system.name,
      ...viewerAddress,
      ...selection,
    });
    const access = await api.authenticate(viewerIdentity);
    const session = await access.openSession(viewerRequest);
    const { result } = await session.getSnapshot(snapshot());
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    if (code === 'identity-aggregate-unavailable') {
      expect(result).toMatchObject({
        failure: {
          message: expect.stringContaining(
            'Refresh the page to load the latest app.',
          ),
        },
      });
    }
    expect(reads).not.toHaveBeenCalled();
  },
);

aggregateTest.each([
  [{ userId: 'refused' }, 'aggregate-authentication-failed'],
  [{ userId: 'mismatched' }, 'aggregate-authentication-failed'],
  [{ userId: 'reader', extra: true }, 'authentication-credentials-invalid'],
] as const)(
  'withholds the Aggregate projection for credentials %j even when telemetry fails',
  async (credentials, code) => {
    const batches = failDiagnosticDelivery();
    const reads = vi.spyOn(
      AggregateVersionRepo.prototype,
      'readStatelessActorSnapshot',
    );
    const access = await viewerApi().authenticate({
      aggregateId: viewerClaims.aggregateId,
      credentials,
    });
    const session = await access.openSession(viewerRequest);
    const { result } = await session.getSnapshot(snapshot());
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(reads).not.toHaveBeenCalled();
    expect(result).not.toHaveProperty('success');
    expect(result).not.toHaveProperty('failure.cause');
    expect(JSON.stringify(result)).not.toContain(
      'Fixture diagnostic delivery unavailable',
    );
    const span = batches
      .flatMap(batch => batch.spans)
      .find(
        span =>
          span.name === 'AggregateApi.authenticate' && span.status === 'error',
      );
    expect(span).toBeDefined();
    if (code === 'aggregate-authentication-failed') {
      const cause =
        credentials.userId === 'mismatched'
          ? 'identity-aggregate-id-mismatch'
          : 'fixture-aggregate-authentication-refused';
      expect(span?.attributes?.['error.cause']).toContain(cause);
      const exit = span?.attributes?.['function.exit'];
      if (process.env['ZEROSPIN_PROFILE'] === '1') {
        expect(JSON.stringify(exit)).toContain(cause);
      } else {
        expect(exit).toBeUndefined();
      }
    }
  },
);

const viewerActor = (actorName: string, actorVersion: number) => ({
  aggregateSessionLock: {
    ...viewerLock,
    origin: { ...viewerLock.origin, actorName, actorVersion },
  },
});
const claimsMismatch = 'session-claims-mismatch';
const actorMismatch = 'actor-capability-mismatch';
const otherViewer = { ...viewerClaims, identity: { userId: 'other' } };
aggregateTest.each([
  [
    'Aggregate claim',
    { expectedClaims: { ...viewerClaims, aggregateId: 'other' } },
    claimsMismatch,
  ],
  [
    'injected user alongside the verified identity',
    {
      expectedUserId: viewerClaims.identity.userId,
      expectedClaims: viewerClaims,
    },
    'aggregate-authorization-arguments-invalid',
  ],
  ['changed identity', { expectedClaims: otherViewer }, claimsMismatch],
  [
    'malformed lock',
    viewerActor('viewer', 0),
    'aggregate-session-lock-invalid',
  ],
  ['Actor name', viewerActor('auditor', 1), actorMismatch],
  ['Actor version', viewerActor('viewer', 2), actorMismatch],
  [
    'session name',
    { sessionName: 'writer' },
    'aggregate-session-lock-unsupported',
  ],
  ['policy', {}, 'session-access-revoked'],
] as const)(
  'denies a verified viewer for %s before reading a snapshot',
  async (reason, change, code) => {
    failDiagnosticDelivery();
    const reads = vi.spyOn(
      AggregateVersionRepo.prototype,
      'readStatelessActorSnapshot',
    );
    const access = await viewerApi().authenticate(
      reason === 'policy'
        ? { ...viewerIdentity, credentials: { userId: 'denied' } }
        : viewerIdentity,
    );
    const session = await access.openSession({ ...viewerRequest, ...change });
    const { result } = await session.getSnapshot(snapshot());
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(result).not.toHaveProperty('success');
    expect(reads).not.toHaveBeenCalled();
  },
);

aggregateTest(
  'returns the addressed Aggregate rows and limits replay to the selected version when diagnostics fail',
  async () => {
    const batches = failDiagnosticDelivery();
    const reads = vi.spyOn(
      AggregateVersionRepo.prototype,
      'readStatelessActorSnapshot',
    );
    const access = await viewerApi().authenticate(viewerIdentity);
    const session = await access.openSession({
      ...viewerRequest,
      expectedClaims: viewerClaims,
    });
    const startup = vi.spyOn(
      AggregateActorVersionRepo.prototype,
      'onRepoStartup',
    );
    expect((await session.getSnapshot(snapshot())).result).toMatchObject({
      _tag: 'Success',
      success: {
        ...viewerAddress,
        aggregateId: viewerClaims.aggregateId,
        sessionName: 'reader',
        claims: {
          aggregateId: viewerClaims.aggregateId,
          identity: viewerClaims.identity,
          projection: {},
          identityBindings: {},
        },
        aggregateIndex: 0,
        resources: [],
      },
    });
    expect(reads).toHaveBeenCalledTimes(1);
    expect(startup).not.toHaveBeenCalled();
    const page = await session.getBrowserCommands({
      args: [{ aggregateVersion: 2, afterAggregateIndex: 0 }],
      traceContext: null,
    });
    expect(page.result).toMatchObject({
      _tag: 'Failure',
      failure: {
        code: 'aggregate-version-unavailable',
        message:
          'The requested version is not available through this capability',
      },
    });
    expect(page.result).not.toHaveProperty('success');
    const spans = batches.flatMap(batch => batch.spans);
    expect(spans).toContainEqual(
      expect.objectContaining({
        name: 'AggregateApi.authenticate',
        status: 'ok',
      }),
    );
    expect(spans.map(span => span.name)).toEqual(
      expect.arrayContaining([
        'AggregateApi.authenticateAggregateClaims',
        'AggregateVersionRepo.authorizeAggregateSession',
      ]),
    );
  },
);

const operatorIdentity = {
  ...operatorAddress,
  credentials: { passcode: '2468' },
};

function readSessionAdmission(chain: ServiceActorChain) {
  const [connection, extra] = chain.getConnections<IState>();
  if (extra) throw new Error('Unexpected second Actor socket');
  const state = connection?.state;
  if (!connection || !state) return;
  return {
    ...state,
    lock: connectionLocks(chain.db).read(connection.id, state),
  };
}

ticketTest.each([
  {
    path: '/ws-service-session-commands',
    modelNames: ['reservation'],
    claims: operatorClaims,
    sessionName: operatorRequest.sessionName,
    readState() {
      const chain = Effect.runSync(
        getServiceActorChain({
          key: {
            systemId: getInstanceSystemId(),
            serviceName: reservations.serviceName,
            actorName: operator.name,
            identity: operatorClaims.identity,
          },
        }),
      );
      return runInDurableObject(chain, readSessionAdmission);
    },
    async issue() {
      const api = new ServiceApi({ systemName: system.name, ...reservations });
      const actor = await api.admit(operatorIdentity);
      const session = await actor.authorize({
        ...operatorRequest,
        serviceSessionLock: { ...operatorLock, contracts: {} },
      });
      return session.createWebSocketTicket({
        args: [{ serviceVersion: 1 }],
        traceContext: null,
      });
    },
  },
])(
  'opens $path once despite forged routing headers',
  async ({ path, issue, readState, modelNames, claims, sessionName }) => {
    await initializeApi();
    const { result } = await issue();
    if (result._tag === 'Failure') throw result.failure;
    const url = `https://tickets.example${path}?ticket=${result.success.ticket}`;
    const headers = {
      Upgrade: 'websocket',
      'x-zerospin-admission': 'forged',
      'x-zerospin-claims': 'caller-claims',
      'x-zerospin-producer': 'caller-node',
    };
    const response = await SELF.fetch(url, { headers });
    expect(response.status).toBe(101);
    const socket = response.webSocket!;
    socket.accept();
    await expect.poll(readState).toEqual({
      binding: expect.any(String),
      phase: 'awaiting-resume',
      lock: { modelNames, contractVersions: {} },
      claims: expect.objectContaining(claims),
      sessionName,
      ownerVersion: 1,
      actorVersion: 1,
      issuedNodeId: null,
    });
    const admitted = await readState();
    const reused = await SELF.fetch(url, { headers });
    expect(reused.status).toBe(401);
    expect(await reused.json()).toEqual({
      message: 'WebSocket ticket is invalid or expired',
    });
    expect(await readState()).toEqual(admitted);
    socket.close();
  },
);

serviceTest.each([
  [{ actorName: 'auditor' }, 'actor-version-unsupported'],
  [{ actorVersion: 2 }, 'actor-version-unsupported'],
  [{ credentials: { passcode: 2468 } }, 'authentication-credentials-invalid'],
  [{ credentials: { passcode: '9876' } }, 'service-authentication-failed'],
] as const)(
  'withholds the Service projection for %j when telemetry fails',
  async (changed, code) => {
    const batches = failDiagnosticDelivery();
    const reads = vi.spyOn(
      ServiceVersionRepo.prototype,
      'readStatelessActorSnapshot',
    );
    const api = new ServiceApi({ systemName: system.name, ...reservations });
    const access = await api.admit({ ...operatorIdentity, ...changed });
    const session = await access.authorize(operatorRequest);
    const { result } = await session.getSnapshot(snapshot());
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(result).not.toHaveProperty('success');
    expect(reads).not.toHaveBeenCalled();
    expect(batches.flatMap(batch => batch.spans)).toContainEqual(
      expect.objectContaining({ name: 'ServiceApi.admit', status: 'error' }),
    );
  },
);

const operatorActor = (actorName: string, actorVersion: number) => ({
  serviceSessionLock: { ...operatorLock, actorName, actorVersion },
});
const serviceMismatch = 'service-actor-target-mismatch';
serviceTest.each([
  [
    'department',
    {
      expectedClaims: { ...operatorClaims, claims: { department: 'support' } },
    },
    claimsMismatch,
  ],
  [
    'malformed lock',
    operatorActor('operator', 0),
    'service-session-lock-invalid',
  ],
  ['Actor name', operatorActor('auditor', 1), serviceMismatch],
  ['Actor version', operatorActor('operator', 2), serviceMismatch],
  [
    'session name',
    { sessionName: 'writer' },
    'service-session-lock-unsupported',
  ],
  ['policy', {}, 'session-access-revoked'],
] as const)(
  'denies a verified operator for %s before reading a snapshot',
  async (reason, change, code) => {
    failDiagnosticDelivery();
    const reads = vi.spyOn(
      ServiceVersionRepo.prototype,
      'readStatelessActorSnapshot',
    );
    const api = new ServiceApi({ systemName: system.name, ...reservations });
    const access = await api.admit(
      reason === 'policy'
        ? { ...operatorIdentity, credentials: { passcode: '2469' } }
        : operatorIdentity,
    );
    const session = await access.authorize({ ...operatorRequest, ...change });
    const { result } = await session.getSnapshot(snapshot());
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(result).not.toHaveProperty('success');
    expect(reads).not.toHaveBeenCalled();
  },
);

serviceTest(
  'returns the addressed Service snapshot for the admitted operator when diagnostic delivery fails',
  async () => {
    const reservationId = 'rsv_stateless';
    const created = await serviceChain().executeDirectCommand({
      command: {
        ...reservations,
        ...operatorAddress,
        commandName: 'createReservation',
        contractVersion: 1,
        origin: 'direct',
        claims: operatorClaims,
        payload: JSON.stringify({ reservationId, expiresAt: 100 }),
      },
    });
    expect(created.result).toMatchObject({
      _tag: 'Success',
      success: { _tag: 'Success' },
    });
    const batches = failDiagnosticDelivery();
    const reads = vi.spyOn(
      ServiceVersionRepo.prototype,
      'readStatelessActorSnapshot',
    );
    const api = new ServiceApi({ systemName: system.name, ...reservations });
    const access = await api.admit(operatorIdentity);
    const session = await access.authorize({
      ...operatorRequest,
      expectedClaims: {
        identity: operatorClaims.identity,
        identityBindings: {},
      },
    });
    const startup = vi.spyOn(
      ServiceActorVersionRepo.prototype,
      'onRepoStartup',
    );
    expect((await session.getSnapshot(snapshot())).result).toMatchObject({
      _tag: 'Success',
      success: {
        ...reservations,
        ...operatorAddress,
        sessionName: 'operator',
        claims: { identity: operatorClaims.identity, identityBindings: {} },
        serviceIndex: 1,
        resolvedThrough: 0,
        resources: [{ id: reservationId, expiresAt: 100 }],
      },
    });
    expect(reads).toHaveBeenCalledTimes(1);
    expect(startup).not.toHaveBeenCalled();
    const spans = batches.flatMap(batch => batch.spans);
    expect(spans).toContainEqual(
      expect.objectContaining({ name: 'ServiceApi.admit', status: 'ok' }),
    );
    expect(spans.map(span => span.name)).toEqual(
      expect.arrayContaining([
        'ServiceApi.authenticateServiceClaims',
        'ServiceVersionRepo.authorizeServiceSession',
      ]),
    );
  },
);

systemTest.each(['resubscribe', 'delete lock', 'expire'] as const)(
  'revalidates a held history delivery when the viewer changes state (%s)',
  async change => {
    const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
    expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    const verified = await viewerApi().authenticate(viewerIdentity);
    const session = await verified.openSession(viewerRequest);
    const nodeId = 'node_history';
    await expect
      .poll(async () => (await session.getSnapshot(snapshot(nodeId))).result)
      .toMatchObject({ success: { aggregateIndex: 0 } });
    const expiresAt = Date.now() + 60_000;
    const { result } = await systemRepo.createSessionWebSocketTicket({
      admission: {
        ...account,
        aggregateId: viewerClaims.aggregateId,
        kind: 'aggregateActor',
        claims: { ...viewerClaims, expiresAt },
        nodeId,
        aggregateSessionLock: viewerLock,
      },
    });
    if (result._tag === 'Failure') throw result.failure;
    const { socket, frames, closed } = await connectLegacyActorSocket(
      systemRepo,
      {
        result: { _tag: 'Success', success: { ticket: result.success } },
      },
    );
    socket.send(
      JSON.stringify({
        type: 'resume',
        nodeId,
        aggregateIndex: 0,
        outcomeIndex: 0,
        dispositionChainHash: genesisDispositionChainHash(),
      }),
    );
    await expect.poll(() => frames.at(-1)?.type).toBe('replay-complete');
    frames.length = 0;
    const sourceKey = {
      systemId: getInstanceSystemId(),
      aggregateName: account.aggregateName,
      actorName: viewer.name,
      aggregateId: viewerClaims.aggregateId,
      identity: viewerClaims.identity,
    };
    const history = Effect.runSync(getAggregateActorChain({ key: sourceKey }));
    const cursor = () =>
      runInDurableObject(history, instance => {
        const [connection] = instance.getConnections<IState>();
        const state = connection?.state;
        return state?.phase === 'live'
          ? state.historyDeliveredThrough
          : undefined;
      });
    const subscribe = JSON.stringify({
      type: 'subscribeHistory',
      afterActorCommandIndex: 0,
    });
    socket.send(subscribe);
    await expect.poll(cursor).toBe(0);

    const check = pauseAccessCheck(
      change === 'resubscribe' ? 'refuse' : 'grant',
    );
    const command = {
      actorName: viewer.name,
      actorVersion: viewer.version,
      aggregateVersion: account.aggregateVersion,
      aggregateIndex: 1,
      id: 'cmd_held_history',
      commandName: 'changeAggregateReservation',
      contractVersion: 1,
      payload: null,
      sessionId: null,
      sessionIndex: null,
      outcome: {
        phase: 'execution',
        _tag: 'Success',
        success: null,
        finalizedAt: new Date(0),
      },
    } as const;
    try {
      expect(
        (await history.appendOriginalCommand({ sourceKey, command })).result
          ._tag,
      ).toBe('Success');
      await runInDurableObject(history, () => check.started);
      if (change === 'resubscribe') {
        socket.send(JSON.stringify({ type: 'unsubscribeHistory' }));
        await expect.poll(cursor).toBe(null);
        socket.send(subscribe);
        await expect.poll(cursor).toBe(0);
      } else if (change === 'delete lock') {
        await runInDurableObject(history, instance => {
          instance.db.delete(instance.schema.connectionLocks).run();
        });
      } else {
        vi.spyOn(Date, 'now').mockReturnValue(expiresAt);
      }
      expect(frames).toEqual([]);
    } finally {
      await runInDurableObject(history, () => check.release());
    }
    if (change === 'resubscribe') {
      await expect
        .poll(() => frames)
        .toEqual([
          {
            type: 'historyCommand',
            command: { ...command, actorCommandIndex: 1 },
          },
        ]);
      expect(access.requireSessionAccess).toHaveBeenCalledTimes(2);
      expect(await cursor()).toBe(1);
      expect(closed).toEqual([]);
      socket.close();
    } else if (change === 'delete lock') {
      await expect
        .poll(() => closed.at(0))
        .toEqual({ code: 4003, reason: 'state-required' });
      expect(frames).toEqual([
        { type: 'state-required', reason: 'connection-state-invalid' },
      ]);
    } else {
      await expect
        .poll(() => closed.at(0))
        .toEqual({ code: 4001, reason: 'session-access-expired' });
      expect(frames).toEqual([]);
    }
  },
);

systemTest(
  'reveals private failure and progress only on the original Node socket',
  async () => {
    const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
    expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    const verified = await viewerApi().authenticate(viewerIdentity);
    const session = await verified.openSession(viewerRequest);
    const sourceKey = viewerKey();
    const history = Effect.runSync(getAggregateActorChain({ key: sourceKey }));
    const nodeId = 'node_private';
    const otherNode = 'node_other';

    for (const device of [nodeId, otherNode]) {
      await expect
        .poll(async () => (await session.getSnapshot(snapshot(device))).result)
        .toMatchObject({ success: { aggregateIndex: 0 } });
    }
    const own = await connectLegacyActorSocket(
      systemRepo,
      await session.createWebSocketTicket(ticketRequest),
    );
    const other = await connectLegacyActorSocket(
      systemRepo,
      await session.createWebSocketTicket(ticketRequest),
    );
    const commandResolution = {
      nodeId,
      pushIndex: 1,
      sessionName: viewerRequest.sessionName,
      claims: {
        aggregateId: sourceKey.aggregateId,
        identity: sourceKey.identity,
      },
      outcome: {
        _tag: 'Failure' as const,
        finalizedAt: new Date(1),
        failure: {
          _tag: 'ZerospinError' as const,
          code: 'fixture-private-completion',
          message: 'Private completion',
          status: null,
          extra: null,
        },
      },
    };
    const result = await history.appendExposedCommands({
      sourceKey,
      commands: [
        {
          id: 'cmd_private_completion',
          commandName: 'changeAggregateReservation',
          aggregateIndex: 1,
          dispositionChainHash: '1'.repeat(64),
          delta: { upserted: [], deleted: [] },
          commandResolution,
        },
      ],
    });
    expect(result.result._tag).toBe('Success');
    const resume = {
      type: 'resume',
      aggregateIndex: 0,
      dispositionChainHash: genesisDispositionChainHash(),
      outcomeIndex: 0,
    };
    own.socket.send(JSON.stringify({ ...resume, nodeId }));
    other.socket.send(JSON.stringify({ ...resume, nodeId: otherNode }));
    await expect
      .poll(() => own.frames.at(-1))
      .toMatchObject({
        type: 'replay-complete',
        aggregateIndex: 1,
        outcomeIndex: 1,
      });
    await expect
      .poll(() => other.frames.at(-1))
      .toMatchObject({
        type: 'replay-complete',
        aggregateIndex: 1,
        outcomeIndex: 0,
      });
    expect(own.frames.at(-2)).toMatchObject({
      type: 'commands',
      commands: [
        { failure: { code: 'fixture-private-completion' }, pushIndex: 1 },
      ],
    });
    expect(other.frames.at(-2)).toMatchObject({
      type: 'commands',
      commands: [{ failure: null }],
    });
    expect(other.frames.at(-2)).not.toHaveProperty('commands.0.pushIndex');
    // Neither a second device nor another identity can inherit this Node's progress.
    other.socket.send(
      JSON.stringify({
        ...resume,
        nodeId: otherNode,
        aggregateIndex: 1,
        dispositionChainHash: '1'.repeat(64),
        outcomeIndex: 1,
      }),
    );
    await expect
      .poll(() => other.closed.at(0))
      .toEqual({ code: 4003, reason: 'state-required' });
    expect(other.frames.at(-1)).toEqual({
      type: 'state-required',
      reason: 'connection-state-invalid',
    });
    expect(
      other.frames.filter(frame => frame.type === 'commands'),
    ).toHaveLength(1);
    const changed = await viewerApi().authenticate({
      ...viewerIdentity,
      credentials: { userId: 'other' },
    });
    const outsider = await changed.openSession(viewerRequest);
    await expect
      .poll(async () => (await outsider.getSnapshot(snapshot(nodeId))).result)
      .toMatchObject({ failure: { code: 'node-admission-identity-mismatch' } });
    const refused = await connectLegacyActorSocket(
      systemRepo,
      await outsider.createWebSocketTicket(ticketRequest),
    );
    refused.socket.send(JSON.stringify({ ...resume, nodeId }));
    await expect
      .poll(() => refused.closed.at(0))
      .toEqual({ code: 4003, reason: 'state-required' });
    expect(refused.frames.at(-1)).toEqual({
      type: 'state-required',
      reason: 'node-identity-mismatch',
    });
    expect(refused.frames.some(frame => frame.type === 'commands')).toBe(false);
    own.socket.close();
  },
);

const socketMismatch = 'aggregate-session-command-identity-mismatch';

systemTest.each([
  ['Aggregate ID', { aggregateId: 'other' }, socketMismatch],
  ['Aggregate name', { aggregateName: 'other' }, socketMismatch],
  ['Aggregate version', { aggregateVersion: 2 }, socketMismatch],
  ['Actor name', { actorName: 'auditor' }, socketMismatch],
  ['Actor version', { actorVersion: 2 }, socketMismatch],
  ['Node ID', { nodeId: 'node_other' }, socketMismatch],
  ['session name', { sessionName: 'writer' }, socketMismatch],
  [
    'claims',
    { claims: { ...viewerClaims, identity: { userId: 'forged' } } },
    socketMismatch,
  ],
  ['ungranted contract', {}, 'aggregate-session-command-contract-unavailable'],
] as const)(
  'refuses an Aggregate socket push before admission for %s',
  async (_, changed, code) => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect((await systemRepo.registerSystemSpec({ spec })).result._tag).toBe(
      'Success',
    );
    const nodeId = 'node_socket';
    const verified = await viewerApi().authenticate(viewerIdentity);
    const session = await verified.openSession(viewerRequest);
    await expect
      .poll(async () => (await session.getSnapshot(snapshot(nodeId))).result)
      .toMatchObject({ success: { aggregateIndex: 0 } });
    const { result } = await session.createWebSocketTicket(ticketRequest);
    if (result._tag === 'Failure') throw result.failure;
    const { socket, frames, nextFrame } = await observeSocket(
      await SELF.fetch(
        `https://tickets.example/ws-aggregate-session-commands?ticket=${result.success.ticket}`,
        { headers: { Upgrade: 'websocket' } },
      ),
    );
    await expect.poll(() => frames.at(-1)?.type).toBe('ready');
    socket.send(
      JSON.stringify({
        type: 'resume',
        nodeId,
        aggregateIndex: 0,
        dispositionChainHash: genesisDispositionChainHash(),
        outcomeIndex: 0,
      }),
    );
    socket.send(
      JSON.stringify({
        type: 'readResourceChanges',
        request: { afterIndex: null },
      }),
    );
    await expect
      .poll(() => frames.at(-1))
      .toMatchObject({
        type: 'resourcePage',
        page: { checkpoint: { aggregateIndex: 0 } },
      });
    const command = {
      ...viewerAddress,
      aggregateId: viewerClaims.aggregateId,
      claims: viewerClaims,
      nodeId,
      sessionName: 'reader',
      sessionId: 'sesn_writer',
      sessionIndex: 1,
      pushIndex: 1,
      commandName: 'changeAggregateReservation',
      contractVersion: 1,
      payload: '{}',
      ...changed,
    };
    const refusal = nextFrame();
    socket.send(JSON.stringify({ type: 'pushAggregateCommand', command }));
    expect(await refusal).toMatchObject({
      type: 'aggregateCommandAdmissionFailed',
      failure: { code },
    });
    const chain = aggregateChain(viewerClaims.aggregateId);
    expect(
      (await chain.getAggregateCommand({ aggregateIndex: 1 })).result,
    ).toEqual({ _tag: 'Success', success: null });
    socket.close(1000, 'Actor check complete');
  },
);

aggregateTest(
  'executes the declared Service read and returns its Aggregate command outcome while the callback still awaits cleanup',
  async () => {
    const chain = aggregateChain('acc_count');

    const repo = accountRepo('acc_count');
    await repo.awaitStartup();
    // Preserve the same submitting row that survives a lost admission reply.
    await runInDurableObject(repo, (_, { storage }) => {
      storage.sql.exec(
        'CREATE TRIGGER hold_submission BEFORE DELETE ON externalInvocations BEGIN SELECT RAISE(IGNORE); END',
      );
    });
    try {
      const result = await chain.executeDirectCommand({
        command: {
          origin: 'direct',
          aggregateName: 'account',
          aggregateId: 'acc_count',
          aggregateVersion: 1,
          commandName: 'requestCount',
          contractVersion: 1,
          payload: '{}',
        },
      });
      expect(result.result).toMatchObject({
        _tag: 'Success',
        success: { _tag: 'Success' },
      });
      const child = (await chain.getAggregateCommand({ aggregateIndex: 2 }))
        .result;
      if (
        child._tag !== 'Success' ||
        child.success?.origin !== 'continuation' ||
        'declaration' in child.success
      ) {
        throw new Error(
          'Expected the admitted completeCount command from the external operation',
        );
      }
      expect(child.success).toMatchObject({
        commandName: 'completeCount',
        sourceIndex: 1,
        operationIndex: 0,
        payload: expect.any(String),
        outcome: { _tag: 'Success' },
      });
      expect(
        (await chain.executeCommand({ aggregateIndex: 2 })).result,
      ).toMatchObject({
        _tag: 'Success',
        success: {
          id: child.success.id,
          operations: [
            {
              operationName: 'create',
              modelName: 'reservationCount',
              resourceId: 'cnt_reservations',
              body: JSON.stringify({ attributes: { count: 0 } }),
            },
          ],
        },
      });
      expect(JSON.parse(child.success.payload)).toEqual({
        payload: {},
        outcome: {
          _tag: 'Success',
          success: 0,
          recordedAt: expect.any(String),
        },
      });
      const parent = await chain.executeCommand({
        aggregateIndex: child.success.sourceIndex,
      });
      if (parent.result._tag !== 'Success') {
        expect.fail('Missing original parent');
      }
      const position = {
        parentCommandId: parent.result.success.id,
        operationIndex: child.success.operationIndex,
      };
      expect((await repo.inspectInvocation(position)).result).toMatchObject({
        success: {
          invocation: {
            status: 'submitting',
            submission: {
              ...position,
              command: { commandName: 'completeCount' },
            },
          },
        },
      });
    } finally {
      await runInDurableObject(repo, (_, { storage }) => {
        storage.sql.exec('DROP TRIGGER hold_submission');
      });
    }
  },
);
aggregateTest.each([
  ['countReservations', 'undeclared'],
  ['undeclared', 'reservations'],
])(
  'refuses an undeclared external API binding %s.%s',
  async (contract, api) => {
    await expect(
      async () =>
        await env.INSTANCE_ROUTER.readExternalServiceApi(
          contract,
          api,
          'countReservations',
          'all',
        ),
    ).rejects.toThrow('not granted');
  },
);
aggregateTest(
  'denies an owner release without a private Aggregate API grant',
  async () => {
    await expect(
      async () =>
        await env.INSTANCE_ROUTER.readAggregateApi(
          {
            aggregateName: 'account',
            aggregateVersion: 1,
            aggregateId: 'acc_private',
          },
          'countReservations',
          'all',
        ),
    ).rejects.toThrow('not granted');
  },
);

serviceTest(
  'reads an Aggregate release through the private Instance router from a Service release',
  async () => {
    expect(getReleaseDependencies(spec, reservations)).toContainEqual({
      binding: 'read',
      release: account,
      method: 'countReservations',
    });
    const address = { ...account, aggregateId: 'acc_service_read' };
    await expect(
      async () =>
        await env.INSTANCE_ROUTER.readAggregateApi(
          address,
          'accountSummary',
          {},
        ),
    ).rejects.toThrow('not granted');
    expect(
      await env.INSTANCE_ROUTER.readAggregateApi(
        address,
        'countReservations',
        'all',
      ),
    ).toEqual(emptyReservations);
  },
);

serviceTest.each([{ aggregateName: 'mailbox' }, { aggregateVersion: 2 }])(
  'withholds an Aggregate grant for %j',
  async changed => {
    const address = { ...account, aggregateId: 'acc_service_read', ...changed };
    await expect(
      async () =>
        await env.INSTANCE_ROUTER.readAggregateApi(
          address,
          'countReservations',
          'all',
        ),
    ).rejects.toThrow('Aggregate API read not granted to this owner release');
  },
);
aggregateTest.each(['forged', 'invalid payload'] as const)(
  'refuses a fresh open before admission for %s',
  async mode => {
    const repo = accountRepo('acc_authorization_pressure');
    const original = system.aggregates.account.releases[1];

    const viewer = makeActor({
      definition: defineAggregateActor({ name: 'viewer' }),
      version: 1,
      db: original.actors.viewer.db,

      authentication: original.actors.viewer.authentication,
      selections: original.actors.viewer.selections,
      contracts: {},
      exposedModels: original.actors.viewer.exposedModels,
      session: {
        initialize: {
          command: original.contracts.changeAggregateReservation,
          payload: () =>
            mode === 'forged'
              ? Effect.fail(
                  makeZerospinError('aggregate-admission-backlog-full'),
                )
              : Effect.succeed({
                  reservationId: 42,
                  expiresAt: 1000,
                  action: 'create',
                }),
        },
      },
    });
    const release = makeAggregate({
      definition: original.definition,
      version: 1,
      models: original.models,
      api: original.api,
      actors: { viewer },
      contracts: {},
      external: original.external,
    });
    const localSystem = makeSystem({
      name: system.name,
      aggregates: {
        account: { releases: { 1: release } },
        organization: system.aggregates.organization,
      },
      services: { reservations: system.services.reservations },
    });

    await runInDurableObject(repo, async ({ db, key }) => {
      const failure = await config.managedRuntime.runPromise(
        decodeAggregateSession({
          ...key,
          request: {
            ...viewerRequest,
            claims: {
              ...viewerClaims,
              aggregateId: key.aggregateId,
              identity: { userId: 'one' },
            },
          },
        }).pipe(
          Effect.flatMap(session =>
            authorizeAggregateSession({
              session,
              db,
              systemId: key.systemId,
            }),
          ),
          Effect.provideService(System, localSystem),
          Effect.flip,
        ),
      );
      expect(failure).toMatchObject({
        code:
          mode === 'forged'
            ? 'aggregate-authorization-failed'
            : 'encode-command-payload-failed',
      });
    });
  },
);
