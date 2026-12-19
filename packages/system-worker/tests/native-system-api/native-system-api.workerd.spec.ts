import { it } from '@effect/vitest';
import { resolveAgentCommand } from '@zerospin/core/agent/makeAgentCommandRef';
import { makeAggregateRelease } from '@zerospin/core/aggregate/make/makeAggregateRelease';
import { makeAggregateActorRelease } from '@zerospin/core/aggregateActor/make/makeAggregateActorRelease/makeAggregateActorRelease';
import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeQueryDbVersion } from '@zerospin/core/models/make/makeQueryDbVersion';
import { makeServiceSessionLock } from '@zerospin/core/serviceSession/make/makeServiceSessionLock';
import { getReleaseDependencies } from '@zerospin/core/system/getReleaseDependencies';
import { makeSystem } from '@zerospin/core/system/make/makeSystem/makeSystem';
import { makeSystemSpec } from '@zerospin/core/system/make/makeSystemSpec';
import { System } from '@zerospin/core/system/System';
import type { IRepoTableData } from '@zerospin/core/system/types';
import type { IReleaseApiMethods } from '@zerospin/core/systemApi/IReleaseApiRpc';
import { makeZerospinError } from '@zerospin/error';
import {
  captureTelemetry,
  emptyTelemetryBatch,
  type IRpcEnvelope,
  type ISpanLinkRecord,
  type ITelemetryBatch,
} from '@zerospin/logger';
import { authorizeAggregateSession } from '@zerospin/owner-release-worker/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession';
import { AggregateVersionRepo } from '@zerospin/owner-release-worker/VersionRepos';
import { createServerClient } from '@zerospin/sdk/server';
import { makeDrizzleSchemaFromTable } from '@zerospin/shapes';
import { getInstanceSystemId } from '@zerospin/system-worker/workerConfiguration/getInstanceSystemId';
import {
  evictDurableObject,
  reset,
  runDurableObjectAlarm,
  runInDurableObject,
  SELF,
} from 'cloudflare:test';
import { env, RpcStub, RpcTarget, withEnv } from 'cloudflare:workers';
import { inArray } from 'drizzle-orm';
import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Layer from 'effect/Layer';
import * as Schema from 'effect/Schema';
import { afterEach, describe, expect, vi } from 'vitest';

import { AggregateActorHistory } from '../../src/AggregateActorVersionChain/AggregateActorHistory.ts';
import { AggregateActorVersionChain } from '../../src/AggregateActorVersionChain/AggregateActorVersionChain.ts';
import { aggregateActorVersionChainNameUtils } from '../../src/AggregateActorVersionChain/aggregateActorVersionChainName.ts';
import { AggregateActorVersionRepo } from '../../src/AggregateActorVersionRepo/AggregateActorVersionRepo.ts';
import { aggregateActorVersionRepoNameUtils } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { AggregateApi } from '../../src/AggregateApi/AggregateApi.ts';
import { appendAggregateCommand } from '../../src/AggregateChain/appendAggregateCommand.ts';
import * as grants from '../../src/AggregateChain/applySessionAccessTx.ts';
import * as sessionAccess from '../../src/AggregateChain/sessionAccess.ts';
import { getAggregateVersionRepo } from '../../src/AggregateVersionRepo/getAggregateVersionRepo.ts';
import { GatewayApi } from '../../src/GatewayApi/GatewayApi.ts';
import { GatewayRequest } from '../../src/GatewayApi/GatewayRequest.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getSystemSpec } from '../../src/getSystemSpec/getSystemSpec.ts';
import { makeRpcApi, rpcMethod } from '../../src/makeRpcApi/makeRpcApi.ts';
import { callOwnerRelease } from '../../src/ownerOperations/callOwnerRelease.ts';
import {
  acquireHostedOwner,
  withHostedOwner,
} from '../../src/ownerOperations/hostedInstanceRouting.ts';
import { WorkerTelemetryLive } from '../../src/repoServices/WorkerTelemetryLive.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { ServiceActorVersionRepo } from '../../src/ServiceActorVersionRepo/ServiceActorVersionRepo.ts';
import { serviceActorVersionRepoNameUtils } from '../../src/ServiceActorVersionRepo/serviceActorVersionRepoName.ts';
import { ServiceApi } from '../../src/ServiceApi/ServiceApi.ts';
import { appendServiceCommand } from '../../src/ServiceChain/appendServiceCommand.ts';
import { SystemApi } from '../../src/SystemApi/SystemApi.ts';
import { SessionAdmissionSchema } from '../../src/SystemRepo/sessionWebSocketTickets/SessionAdmissionSchema.ts';
import type { SystemRepo } from '../../src/SystemRepo/SystemRepo.ts';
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
const aggregateTest = testIn('native-system-api-aggregate');
const serviceTest = testIn('native-system-api-service');

declare global {
  namespace Cloudflare {
    interface Env {
      NATIVE_TEST_SYSTEM_REPO: DurableObjectNamespace<SystemRepo>;
    }
  }
}

afterEach(async () => {
  vi.restoreAllMocks();
  // The RPC method is inherited; spy restoration must not leave a public subclass shadow.
  Reflect.deleteProperty(SystemApi.prototype, 'healthcheck');
  await reset();
});

async function connectActorSocket(
  systemRepo: Pick<DurableObjectStub<SystemRepo>, 'fetch'>,
  ticket: string,
) {
  const response = await systemRepo.fetch(
    new Request(
      `https://tickets.example/ws-aggregate-session-commands?ticket=${ticket}`,
      { headers: { Upgrade: 'websocket', 'x-zerospin-grant': 'forged' } },
    ),
  );
  expect(response.status).toBe(101);
  const socket = response.webSocket;
  if (socket === null) expect.fail('Expected an Actor WebSocket');
  const frames: (typeof AggregateSocketServerMessageSchema.Type)[] = [];
  socket.addEventListener('message', event => {
    frames.push(
      Schema.decodeUnknownSync(
        Schema.fromJsonString(AggregateSocketServerMessageSchema),
      )(event.data, { onExcessProperty: 'error' }),
    );
  });
  const closed: { code: number; reason: string }[] = [];
  socket.addEventListener('close', event => {
    closed.push({ code: event.code, reason: event.reason });
  });
  socket.accept();
  await expect.poll(() => frames.at(-1)?.type).toBe('ready');
  return { socket, frames, closed };
}

// 1. Open both Mailbox releases. 2. Revoke in the Organization. 3. Replace a grant
// during a check. 4. Refuse the old Node. 5. Reject malformed RPCs. 6. Retry in order.
systemTest(
  'checks a separate Organization before releasing Mailbox data and executing admitted commands',
  async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    const registered = await systemRepo.registerSystemSpec({
      spec: makeSystemSpec({ system }),
    });
    expect(registered.result).toMatchObject({ _tag: 'Success' });
    const systemId = getInstanceSystemId();
    const mailbox = env.AGGREGATE_CHAIN.getByName(
      `ac_${systemId}/mailbox/mailbox`,
    );
    const organization = env.AGGREGATE_CHAIN.getByName(
      `ac_${systemId}/organization/organization`,
    );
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
      kind: 'system' as const,
      commandName: 'setAccess',
      contractVersion: 1,
    };
    const allowed = {
      _tag: 'Success',
      success: { result: { _tag: 'Success' } },
    };
    const denied = {
      _tag: 'Failure',
      failure: { code: 'session-access-revoked' },
    };
    const initial = await organization.executeDirectSystemCommand({
      command: {
        ...access,
        payload: JSON.stringify({ ...member, grantedAt: 1000 }),
      },
    });
    expect(initial.result).toMatchObject(allowed);
    const initialized = await mailbox.executeDirectSystemCommand({
      command: {
        ...mailboxKey,
        kind: 'system',
        commandName: 'initialize',
        contractVersion: 1,
        payload: JSON.stringify({ organizationId: 'organization' }),
      },
    });
    expect(initialized.result).toMatchObject(allowed);

    // 1. Hold background delivery so both releases open before provider catch-up.
    for (const chain of [organization, mailbox]) {
      await runInDurableObject(chain, instance => {
        vi.spyOn(instance, 'onAlarm').mockResolvedValue(undefined);
      });
    }
    const subject = {
      userId: member.userId,
      aggregateId: mailboxKey.aggregateId,
    };
    const actor = system.aggregates.mailbox.releases[1].actors.web;
    const open = async (aggregateVersion: number) => {
      const definition = {
        aggregateName: 'mailbox',
        aggregateVersion,
        actorName: actor.name,
        actorVersion: actor.version,
      };
      const identity = await new AggregateApi({
        systemName: system.name,
        ...definition,
      }).authenticate({
        aggregateId: subject.aggregateId,
        credentials: { userId: subject.userId },
      });
      return identity.openSession({
        sessionName: 'reader',
        aggregateSessionLock: makeAggregateSessionLock({
          ...definition,
          sessionName: 'reader',
          claimsSchema: actor.claimsSchema,
          models: actor.exposedModels,
          modelNames: Object.keys(actor.exposedModels),
          contracts: actor.contracts,
        }),
      });
    };
    const grant = () =>
      runInDurableObject(mailbox, ({ db, schema }) =>
        db.select().from(schema.sessionGrants).get(),
      );
    const progress = () =>
      runInDurableObject(mailbox, ({ db, schema }) =>
        db.select().from(schema.commandProgress).get(),
      );
    expect(await grant()).toBeUndefined();
    const ticketRequest: { args: []; traceContext: null } = {
      args: [],
      traceContext: null,
    };
    const session = await open(1);
    const first = (await session.createWebSocketTicket(ticketRequest)).result;
    if (first._tag !== 'Success' || !first.success.grantId) {
      expect.fail(JSON.stringify(first));
    }
    const earlyGrant = first.success.grantId;
    const other = await open(2);
    expect(
      (await other.createWebSocketTicket(ticketRequest)).result,
    ).toMatchObject({ success: { grantId: earlyGrant } });
    const firstNode = { nodeId: 'node_early', expectedGrantId: earlyGrant };
    await expect
      .poll(
        async () =>
          (await session.getSnapshot({ args: [firstNode], traceContext: null }))
            .result,
        { timeout: 6000 },
      )
      .toMatchObject({ success: { grantId: earlyGrant, aggregateIndex: 1 } });
    const baseline = (
      await session.getSnapshot({ args: [firstNode], traceContext: null })
    ).result;
    if (baseline._tag !== 'Success') expect.fail(JSON.stringify(baseline));
    const resume = JSON.stringify({
      type: 'resume',
      nodeId: firstNode.nodeId,
      outcomeIndex: 0,
      aggregateIndex: 1,
      dispositionChainHash: baseline.success.dispositionChainHash,
    });
    const live = await connectActorSocket(systemRepo, first.success.ticket);
    live.socket.send(resume);
    await expect.poll(() => live.frames.at(-1)?.type).toBe('replay-complete');
    const waiting = (await session.createWebSocketTicket(ticketRequest)).result;
    if (waiting._tag !== 'Success') expect.fail(JSON.stringify(waiting));
    const lagging = await connectActorSocket(
      systemRepo,
      waiting.success.ticket,
    );
    const provider = await Effect.runPromise(
      getAggregateVersionRepo({ key: { systemId, ...organizationKey } }),
    );
    using reader: Disposable & IReleaseApiMethods =
      await provider.getReleaseApi(['mailboxAccessSince']);
    const append = {
      ...mailboxKey,
      kind: 'system' as const,
      commandName: 'append',
      contractVersion: 1,
    };
    const backlog = await mailbox.executeDirectSystemCommand({
      command: { ...append, payload: JSON.stringify({ value: 'earlier' }) },
    });
    expect(backlog.result).toMatchObject(allowed);
    await expect
      .poll(() => live.frames.at(-1), { timeout: 5000 })
      .toMatchObject({ type: 'commands', commands: [{ aggregateIndex: 2 }] });
    // 2. The protected replay must catch up through the revocation.
    const removal = {
      ...access,
      aggregateVersion: 2,
      payload: JSON.stringify({ ...member, grantedAt: null }),
    };
    expect(
      (await organization.executeDirectSystemCommand({ command: removal }))
        .result,
    ).toMatchObject(allowed);
    expect((await reader.mailboxAccessSince!(member)).result).toEqual({
      _tag: 'Success',
      success: new Date(1000),
    });
    lagging.socket.send(resume);
    await expect
      .poll(() => lagging.closed.at(0))
      .toEqual({ code: 4003, reason: 'session-access-revoked' });
    expect(lagging.frames.filter(frame => frame.type === 'commands')).toEqual(
      [],
    );
    const page = await session.getBrowserCommands({
      args: [
        {
          nodeId: firstNode.nodeId,
          aggregateVersion: 1,
          afterAggregateIndex: 1,
        },
      ],
      traceContext: null,
    });
    expect(page.result).toMatchObject(denied);
    expect((await reader.mailboxAccessSince!(member)).result).toEqual({
      _tag: 'Success',
      success: null,
    });
    expect(await grant()).toBeUndefined();
    expect(await progress()).toMatchObject({ finalizedThroughIndex: 2 });
    // 3. Regrant twice at one Mailbox floor while the old answer is in flight.
    const restored = {
      ...access,
      aggregateVersion: 2,
      payload: JSON.stringify({ ...member, grantedAt: 2000 }),
    };
    expect(
      (await organization.executeDirectSystemCommand({ command: restored }))
        .result,
    ).toMatchObject(allowed);
    const offline = await open(1);
    const prior = (await offline.createWebSocketTicket(ticketRequest)).result;
    if (prior._tag !== 'Success' || !prior.success.grantId) {
      expect.fail(JSON.stringify(prior));
    }
    const priorGrant = prior.success.grantId;
    expect(await grant()).toMatchObject({ grantId: priorGrant, startedAt: 2 });
    const priorNode = { nodeId: 'node_offline', expectedGrantId: priorGrant };
    expect(
      (await offline.getSnapshot({ args: [priorNode], traceContext: null }))
        .result,
    ).toMatchObject({ success: { grantId: priorGrant, aggregateIndex: 2 } });
    const actorCommand = {
      ...append,
      kind: 'actor' as const,
      claims: subject,
      actorName: 'web',
      actorVersion: 1,
      sessionName: 'reader',
      nodeId: priorNode.nodeId,
      pushIndex: 1,
      payload: JSON.stringify({ value: 'obsolete' }),
    };
    const admitted = (
      await mailbox.admitFromAggregateNode({
        commands: [actorCommand],
        grantId: priorGrant,
      })
    ).result;
    if (
      admitted._tag !== 'Success' ||
      admitted.success[0]?._tag !== 'Admitted'
    ) {
      expect.fail(JSON.stringify(admitted));
    }
    // Hold the actual answer just before AggregateChain compares the expected grant.
    const apply = grants.applySessionAccessTx;
    const gate = Promise.withResolvers<void>();
    const suspended = vi
      .spyOn(grants, 'applySessionAccessTx')
      .mockImplementationOnce((db, decision) => {
        return Effect.promise(() => gate.promise).pipe(
          Effect.andThen(apply(db, decision)),
        );
      });
    const delayed = offline.createWebSocketTicket(ticketRequest);
    let fresh;
    try {
      await expect
        .poll(() => suspended.mock.calls[0]?.[1].accessSince?.getTime())
        .toBe(2000);
      expect(
        (await organization.executeDirectSystemCommand({ command: removal }))
          .result,
      ).toMatchObject(allowed);
      expect(
        (
          await organization.executeDirectSystemCommand({
            command: {
              ...access,
              aggregateVersion: 2,
              payload: JSON.stringify({ ...member, grantedAt: 3000 }),
            },
          })
        ).result,
      ).toMatchObject(allowed);
      fresh = await open(1);
    } finally {
      gate.resolve();
    }
    const issued = (await fresh.createWebSocketTicket(ticketRequest)).result;
    if (issued._tag !== 'Success' || !issued.success.grantId) {
      expect.fail(JSON.stringify(issued));
    }
    const grantId = issued.success.grantId;
    expect(grantId).not.toBe(priorGrant);
    expect((await delayed).result).toMatchObject(denied);
    expect(await grant()).toMatchObject({
      grantId,
      startedAt: 2,
      accessSince: new Date(3000),
    });
    expect(await progress()).toMatchObject({
      admittedThroughIndex: 3,
      finalizedThroughIndex: 2,
    });
    // 4. The old ticket, Node and admitted original cannot use the new grant.
    const spent = await systemRepo.fetch(
      new Request(
        `https://tickets.example/ws-aggregate-session-commands?ticket=${prior.success.ticket}`,
        { headers: { Upgrade: 'websocket' } },
      ),
    );
    expect(spent.status).toBe(401);
    expect(
      (await offline.createWebSocketTicket(ticketRequest)).result,
    ).toMatchObject(denied);
    expect(
      (
        await fresh.getBrowserCommands({
          args: [
            {
              nodeId: priorNode.nodeId,
              aggregateVersion: 1,
              afterAggregateIndex: 2,
            },
          ],
          traceContext: null,
        })
      ).result,
    ).toMatchObject({ failure: { code: 'node-admission-identity-mismatch' } });
    expect(
      (
        await mailbox.admitFromAggregateNode({
          commands: [{ ...actorCommand, pushIndex: 2 }],
          grantId,
        })
      ).result,
    ).toMatchObject(denied);
    const node = { nodeId: 'node_fresh', expectedGrantId: grantId };
    expect(
      (await fresh.getSnapshot({ args: [node], traceContext: null })).result,
    ).toMatchObject({ success: { grantId, aggregateIndex: 2 } });
    expect((await mailbox.executeCommandsThrough(3)).result._tag).toBe(
      'Success',
    );
    expect(
      (await mailbox.getAggregateCommand({ aggregateIndex: 3 })).result,
    ).toMatchObject({
      success: {
        id: admitted.success[0].id,
        aggregateIndex: 3,
        outcome: { result: denied },
      },
    });
    await expect
      .poll(() => live.closed.at(0), { timeout: 5000 })
      .toEqual({ code: 4003, reason: 'session-access-revoked' });
    expect(
      live.frames.flatMap(frame =>
        frame.type === 'commands'
          ? frame.commands.map(command => command.aggregateIndex)
          : [],
      ),
    ).toEqual([2]);
    const consumer = await Effect.runPromise(
      getAggregateVersionRepo({ key: { systemId, ...mailboxKey } }),
    );
    // 5. Invalid RPC inputs must leave the current grant intact.
    const actorSubject = { actorName: actor.name, userId: member.userId };
    expect(
      (
        await mailbox.getSessionGrant({
          ...actorSubject,
          aggregateVersion: 0,
          freshOpen: true,
        })
      ).result,
    ).toMatchObject({ failure: { code: 'session-grant-request-invalid' } });
    expect(
      (
        await mailbox.applyOriginalSessionAccess({
          ...actorSubject,
          nodeId: node.nodeId,
          // @ts-expect-error A timestamp on the wire must be a Date.
          accessSince: 3000,
        })
      ).result,
    ).toMatchObject({ failure: { code: 'session-original-access-invalid' } });
    expect(
      (await consumer.checkSessionAccess({ ...actorSubject, userId: '' }))
        .result,
    ).toMatchObject({ failure: { code: 'session-access-subject-invalid' } });
    await expect(async () => {
      // @ts-expect-error An unknown read mode must never select ordinary reads.
      await consumer.getReleaseApi(['values'], 'latest');
    }).rejects.toThrow('SchemaError');
    expect(await grant()).toMatchObject({ grantId, startedAt: 2 });
    using visible: Disposable & IReleaseApiMethods =
      await consumer.getReleaseApi(['values']);
    const messages = ['earlier'];
    // 6. Interrupt Organization replay and retry the same admitted command.
    let down = false;
    await runInDurableObject(organization, chain => {
      const queue = chain.replayCommandsFanout;
      const getPage = queue.getPage.bind(queue);
      const prototype: typeof queue = Object.getPrototypeOf(queue);
      vi.spyOn(prototype, 'getPage').mockImplementation(request => {
        if (down) {
          throw new Error('Organization replay temporarily unavailable');
        }
        return getPage(request);
      });
    });
    for (const revoked of [false, true]) {
      const pushIndex = revoked ? 2 : 1;
      const aggregateIndex = revoked ? 6 : 4;
      const value = 'original-' + pushIndex;
      const next = 'next-' + pushIndex;
      const command = {
        ...actorCommand,
        nodeId: node.nodeId,
        pushIndex,
        payload: JSON.stringify({ value }),
      };
      const pending = (
        await mailbox.admitFromAggregateNode({ commands: [command], grantId })
      ).result;
      if (
        pending._tag !== 'Success' ||
        pending.success[0]?._tag !== 'Admitted'
      ) {
        expect.fail(JSON.stringify(pending));
      }
      expect(
        (
          await mailbox.admitDirectSystemCommand({
            command: { ...append, payload: JSON.stringify({ value: next }) },
          })
        ).result._tag,
      ).toBe('Success');
      down = true;
      const unavailable = {
        _tag: 'Failure',
        failure: { code: 'session-access-unavailable' },
      };
      expect(
        (await mailbox.executeCommandsThrough(aggregateIndex + 1)).result._tag,
      ).toBe('Failure');
      expect(
        (await fresh.getSnapshot({ args: [node], traceContext: null })).result,
      ).toMatchObject(unavailable);
      const blocked = await open(2);
      expect(
        (await blocked.createWebSocketTicket(ticketRequest)).result,
      ).toMatchObject(unavailable);
      expect(
        (
          await mailbox.admitFromAggregateNode({
            commands: [{ ...command, pushIndex: pushIndex + 1 }],
            grantId,
          })
        ).result,
      ).toMatchObject(unavailable);
      expect(await progress()).toMatchObject({
        admittedThroughIndex: aggregateIndex + 1,
        finalizedThroughIndex: aggregateIndex - 1,
      });
      expect(
        (await mailbox.getAggregateCommand({ aggregateIndex })).result,
      ).toMatchObject({
        success: { id: pending.success[0].id, outcome: null },
      });
      expect(await grant()).toMatchObject({ grantId, startedAt: 2 });
      expect((await visible.values!(undefined)).result).toEqual({
        _tag: 'Success',
        success: messages,
      });
      down = false;
      if (revoked) {
        expect(
          (await organization.executeDirectSystemCommand({ command: removal }))
            .result,
        ).toMatchObject(allowed);
      }
      await expect
        .poll(
          async () =>
            (await mailbox.executeCommandsThrough(aggregateIndex + 1)).result,
          { timeout: 6000 },
        )
        .toMatchObject({ _tag: 'Success' });
      expect(
        (await mailbox.getAggregateCommand({ aggregateIndex })).result,
      ).toMatchObject({
        success: {
          id: pending.success[0].id,
          aggregateIndex,
          outcome: {
            result: revoked ? denied : { _tag: 'Success' },
            finalizedAt: expect.any(Date),
          },
        },
      });
      expect(
        (
          await mailbox.getAggregateCommand({
            aggregateIndex: aggregateIndex + 1,
          })
        ).result,
      ).toMatchObject({
        success: { outcome: { result: { _tag: 'Success' } } },
      });
      if (!revoked) messages.push(value);
      messages.push(next);
      expect((await visible.values!(undefined)).result).toEqual({
        _tag: 'Success',
        success: messages,
      });
    }
    expect(await grant()).toBeUndefined();
  },
  45000,
);

// 1. Share one grant. 2. Admit a protected command. 3. Replace access before execution.
systemTest(
  'an admitted Actor command cannot execute under a regrant in another release',
  async () => {
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const aggregateId = 'acc_grant_order';
    const chain = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/${aggregateId}/account`,
    );
    const userId = 'arv_carol';
    const owner = { aggregateName: 'account', aggregateId };
    const grant = {
      ...owner,
      kind: 'system' as const,
      aggregateVersion: 1,
      commandName: 'changeAggregateReservation',
      contractVersion: 1,
      payload: JSON.stringify({
        reservationId: userId,
        action: 'create',
        expiresAt: 1,
      }),
    };
    await chain.admitDirectSystemCommand({ command: grant });
    expect((await chain.executeCommandsThrough(1)).result._tag).toBe('Success');
    expect(
      await runInDurableObject(chain, ({ db, schema }) =>
        db.select().from(schema.sessionGrants).all(),
      ),
    ).toEqual([]);
    // 1. Both releases must open the same access period.
    const grants = [];
    for (const aggregateVersion of [1, 2] as const) {
      const actor =
        system.aggregates.account.releases[aggregateVersion].actors.holder;
      const definition = {
        aggregateName: 'account',
        aggregateVersion,
        actorName: actor.name,
        actorVersion: actor.version,
      };
      const identity = await new AggregateApi({
        systemName: system.name,
        ...definition,
      }).authenticate({ aggregateId, credentials: { userId } });
      const session = await identity.openSession({
        sessionName: 'reader',
        aggregateSessionLock: makeAggregateSessionLock({
          ...definition,
          sessionName: 'reader',
          claimsSchema: actor.claimsSchema,
          models: actor.exposedModels,
          modelNames: Object.keys(actor.exposedModels),
          contracts: actor.contracts,
        }),
      });
      const issued = (
        await session.createWebSocketTicket({ args: [], traceContext: null })
      ).result;
      if (issued._tag !== 'Success' || issued.success.grantId === undefined) {
        expect.fail(JSON.stringify(issued));
      }
      grants.push(issued.success.grantId);
    }
    const grantId = grants[0]!;
    expect(grants[1]).toBe(grantId);
    // 2. Require a registered Node before admitting the command.
    const producer = {
      nodeId: 'node_carol',
      aggregateVersion: 2,
      actorName: 'holder',
      actorVersion: 2,
      claims: { userId, aggregateId },
      sessionName: 'reader',
    };
    const denied = {
      _tag: 'Failure',
      failure: { code: 'session-access-revoked' },
    };
    expect(
      (await chain.registerNode({ ...producer, create: true })).result,
    ).toMatchObject(denied);
    const command = {
      ...owner,
      ...producer,
      kind: 'actor' as const,
      pushIndex: 1,
      commandName: 'receiveCommand',
      contractVersion: 1,
      payload: '{}',
    };
    expect(
      (await chain.admitFromAggregateNode({ commands: [command] })).result,
    ).toMatchObject(denied);
    expect(
      (
        await chain.registerNode({
          ...producer,
          create: true,
          grantId,
          aggregateIndex: 1,
        })
      ).result._tag,
    ).toBe('Success');

    expect(
      (await chain.admitFromAggregateNode({ commands: [command], grantId }))
        .result,
    ).toMatchObject({ success: [{ _tag: 'Admitted' }] });
    expect((await chain.executeCommandsThrough(2)).result._tag).toBe('Success');
    expect(
      (await chain.getAggregateCommand({ aggregateIndex: 2 })).result,
    ).toMatchObject({ success: { outcome: { result: { _tag: 'Success' } } } });

    // 3. Execute removal and regrant before the old Node's next original.
    const admitted = await runInDurableObject(chain, ({ db }) =>
      db.transaction(tx => {
        Effect.runSync(
          appendAggregateCommand(tx, {
            ...grant,
            payload: JSON.stringify({
              reservationId: userId,
              action: 'delete',
              expiresAt: 0,
            }),
          }),
        );
        Effect.runSync(appendAggregateCommand(tx, grant));
        return Effect.runSync(
          appendAggregateCommand(tx, { ...command, pushIndex: 2 }),
        );
      }),
    );
    const finished = await chain.executeCommandsThrough(5);
    expect(finished.result).toMatchObject({ _tag: 'Success' });
    const retained = (await chain.getAggregateCommand({ aggregateIndex: 5 }))
      .result;
    expect(retained).toMatchObject({
      _tag: 'Success',
      success: {
        id: admitted.id,
        aggregateIndex: 5,
        outcome: {
          result: {
            _tag: 'Failure',
            failure: { code: 'session-access-revoked' },
          },
          finalizedAt: expect.any(Date),
        },
      },
    });
    expect(
      await runInDurableObject(chain, ({ db, schema }) =>
        db.select().from(schema.sessionGrants).all(),
      ),
    ).toEqual([]);
    expect(
      (await chain.admitFromAggregateNode({ commands: [command], grantId }))
        .result,
    ).toMatchObject(denied);
  },
);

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
  const release = { serviceName: 'reservations', serviceVersion: 1 };
  const page = { rows: [], checkpoint: null };
  class Repo extends RpcTarget {
    readPage() {
      return {
        result: { _tag: 'Success', success: page },
        telemetry: emptyTelemetryBatch(),
      };
    }
  }
  class Owner extends RpcTarget {
    fetch() {
      return new Response('owner response');
    }

    getServiceVersionRepo() {
      return new Repo();
    }
  }
  async function withOwnerStub(
    run: (original: RpcStub<Owner>) => Promise<void>,
  ) {
    using original = new RpcStub(new Owner());
    // Retain this exact stub to verify explicit disposal independent of garbage collection.
    await withEnv(
      {
        ...env,
        ZEROSPIN_HOSTED_INSTANCE_ROUTING: { openOwner: async () => original },
      },
      () => run(original),
    );
  }

  it('disposes a hosted owner while its response body and child repo remain usable', () =>
    withOwnerStub(async original => {
      const returned = await withHostedOwner(release, async owner => ({
        response: await owner.fetch(new Request('https://owner.test/')),
        repo: await owner.getServiceVersionRepo({
          ...release,
          systemId: getInstanceSystemId(),
        }),
      }));
      if (!returned) throw new Error('Expected a routed owner.');
      using repo = returned.repo as typeof returned.repo & Disposable;
      await expect(async () => await original.fetch()).rejects.toThrow(
        /dispos/i,
      );
      expect(await returned.response.text()).toBe('owner response');
      expect((await repo.readPage(null)).result).toEqual({
        _tag: 'Success',
        success: page,
      });
    }));

  it('disposes a hosted owner when the scoped operation fails', () =>
    withOwnerStub(async original => {
      const exit = await Effect.runPromiseExit(
        Effect.scoped(
          Effect.gen(function* () {
            yield* acquireHostedOwner(release);
            return yield* Effect.fail('owner operation failed');
          }),
        ),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      await expect(async () => await original.fetch()).rejects.toThrow(
        /dispos/i,
      );
    }));

  it('keeps a colocated owner operation in its caller scope', async () => {
    let released = false;
    const local = Effect.acquireRelease(Effect.succeed(null), () =>
      Effect.sync(() => {
        released = true;
      }),
    );
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const value = yield* callOwnerRelease({
            env: { SERVICE_VERSION_REPO: {} },
            release,
            local,
            request: {
              recorded: {
                type: 'service',
                command: {
                  ...release,
                  kind: 'system',
                  commandName: 'reserve',
                  contractVersion: 1,
                  payload: '{}',
                },
              },
              outcome: {
                result: { _tag: 'Success', success: null },
                finalizedAt: new Date(0),
              },
            },
          });
          expect(value).toBeNull();
          expect(released).toBe(false);
        }),
      ),
    );
    expect(released).toBe(true);
  });

  it('selects exact release methods over one authenticated HTTP batch per call', async () => {
    const seed = getNativeSystemApi(getInstanceSystemId());
    await Effect.runPromise(seed.acceptSystemSpec());
    await Effect.runPromise(seed.initialize());
    const fetch = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((input, init) => SELF.fetch(input, init));
    const url = 'https://instance.test';
    const client = createServerClient({ url, secretKey: 'sk_dev' });
    const account = await client.getAggregateApi(
      system.aggregates.account.releases[1],
      'alice',
    );
    const reservations = await client.getServiceApi(
      system.services.reservations.releases[1],
    );
    const expected = {
      result: {
        _tag: 'Success',
        success: {
          count: 0,
          fields: ['findFirst', 'findFirstOrThrow', 'findMany', 'models'],
        },
      },
    };
    expect(await account.countReservations('all')).toEqual(expected);
    expect(await reservations.countReservations('all')).toEqual(expected);
    expect(fetch).toHaveBeenCalledTimes(2);
    // @ts-expect-error Exercise server input decoding with a mismatched wire payload.
    await expect(account.countReservations(0)).rejects.toThrow();
    const denied = createServerClient({ url, secretKey: 'pk_dev' });
    await expect(
      denied
        .getServiceApi(system.services.reservations.releases[1])
        .countReservations('all'),
    ).rejects.toThrow();
  });
  it.effect('reads committed rows from the addressed Aggregate ID', () =>
    Effect.gen(function* () {
      const api = getNativeSystemApi(getInstanceSystemId());
      yield* api.acceptSystemSpec();
      yield* api.initialize();
      const account = system.aggregates.account.releases[1];
      const db = makeQueryDbVersion({ models: account.models });
      const query = db.findFirst(agentReservationV1, {
        columns: { id: true, expiresAt: true },
      });
      const accounts = [
        ['alice', 100],
        ['bob', 200],
      ] as const;
      for (const [aggregateId, expiresAt] of accounts) {
        const outcome = yield* api.executeSystemAggregateCommand(account, {
          aggregateId,
          contractName: 'changeAggregateReservation',
          payload: {
            reservationId: 'arv_shared',
            expiresAt,
            action: 'create',
          },
        });
        expect(outcome.result._tag).toBe('Success');
      }
      for (const [aggregateId, expected] of accounts) {
        const row = yield* api.executeAggregateQuery({
          aggregateName: account.name,
          aggregateVersion: account.version,
          aggregateId,
          query,
        });
        expect(row).toEqual({ id: 'arv_shared', expiresAt: expected });
      }
    }),
  );

  it('serves explicit historical Aggregate and Service releases until retirement', async () => {
    const catalog = env.SYSTEM_REPO.getByName('system');
    const historical = makeSystemSpec({ system });
    const current = makeSystemSpec({
      system: makeSystem({
        name: system.name,
        aggregates: { account: system.aggregates.account },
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
    expect(await gateway.aggregate(aggregateAddress)).not.toBeInstanceOf(
      AggregateApi,
    );
    expect(await gateway.service(serviceAddress)).not.toBeInstanceOf(
      ServiceApi,
    );
  });
  it('allocates distinct Aggregate and Service commands on every execution', async () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const api = getNativeSystemApi(getInstanceSystemId());
        yield* api.acceptSystemSpec();
        yield* api.initialize();
        const aggregate = system.aggregates['agent-account'].releases[1];
        const service = system.services.reservations.releases[1];
        const grant = aggregateExpiry1.contracts.expireAggregateReservation;
        const contract = aggregate.contracts.expireAggregateReservation;
        expect(grant).toEqual({
          commandName: contract.commandName,
          version: contract.version,
        });
        expect(resolveAgentCommand(grant, aggregate.contracts)).toBe(contract);
        expect(aggregate.system.expireAggregateReservation).toBe(contract);
        yield* api.executeSystemAggregateCommand(aggregate, {
          aggregateId: 'acc_outcomes',
          contractName: 'changeAggregateReservation',
          payload: {
            reservationId: 'arv_outcome',
            expiresAt: 9_000,
            action: 'create',
          },
        });
        for (const { execution, result } of [
          {
            execution: api.executeSystemAggregateCommand(aggregate, {
              aggregateId: 'acc_outcomes',
              contractName: 'changeAggregateReservation',
              payload: {
                reservationId: 'arv_outcome',
                expiresAt: 10_000,
                action: 'update',
              },
            }),
            result: { _tag: 'Success' },
          },
          {
            execution: api.executeSystemAggregateCommand(aggregate, {
              aggregateId: 'acc_outcomes',
              contractName: 'expireAggregateReservation',
              payload: { reservationId: 'arv_missing' },
            }),
            result: {
              _tag: 'Failure',
              failure: { code: 'reservation-not-selected' },
            },
          },
          {
            execution: api.executeServiceCommand(service, {
              contractName: 'performReservationWork',
              payload: {
                reservationId: 'rsv_outcome',
                expiresAt: 10_000,
                mode: 'noop',
              },
            }),
            result: { _tag: 'Success' },
          },
          {
            execution: api.executeServiceCommand(service, {
              contractName: 'createReservation',
              payload: { reservationId: 'rsv_refused', expiresAt: -2 },
            }),
            result: {
              _tag: 'Failure',
              failure: { code: 'reservation-create-refused' },
            },
          },
        ]) {
          const outcome = yield* execution;
          expect(outcome).toMatchObject({
            result,
            finalizedAt: expect.any(Date),
          });
          expect(Object.keys(outcome).sort()).toEqual([
            'finalizedAt',
            'result',
          ]);
          yield* Effect.sleep('2 millis');
          const repeated = yield* execution;
          expect(repeated.result).toEqual(outcome.result);
          expect(repeated.finalizedAt.getTime()).toBeGreaterThan(
            outcome.finalizedAt.getTime(),
          );
        }
        // Discard a committed reply, then author one retry of the same Effect.
        let discardReply = true;
        yield* api
          .executeServiceCommand(service, {
            contractName: 'performReservationWork',
            payload: {
              reservationId: 'rsv_ambiguous',
              expiresAt: 10_000,
              mode: 'noop',
            },
          })
          .pipe(
            Effect.flatMap(outcome => {
              if (discardReply) {
                discardReply = false;
                return Effect.fail('simulated ambiguous timeout');
              }
              return Effect.succeed(outcome);
            }),
            Effect.retry({ times: 1 }),
          );
        const aggregateChain = env.AGGREGATE_CHAIN.getByName(
          `ac_${getInstanceSystemId()}/acc_outcomes/agent-account`,
        );
        const serviceChain = env.SERVICE_CHAIN.getByName(
          `sc_${getInstanceSystemId()}/reservations`,
        );
        yield* Effect.promise(() =>
          runInDurableObject(aggregateChain, async instance => {
            const rows = [];
            for (const aggregateIndex of [1, 2, 3, 4, 5]) {
              const result = (
                await instance.getAggregateCommand({ aggregateIndex })
              ).result;
              if (result._tag !== 'Success' || result.success === null) {
                expect.fail('Expected retained Aggregate command');
              }
              rows.push(result.success);
            }
            const ids = rows.map(row => row.id);
            expect(new Set(ids).size).toBe(5);
            expect(ids).toEqual([...ids].sort());
            expect(ids).toEqual(
              Array.from({ length: 5 }, () =>
                expect.stringMatching(
                  /^cmd_agent-account_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
                ),
              ),
            );
          }),
        );
        yield* Effect.promise(() =>
          runInDurableObject(serviceChain, async instance => {
            const { db, schema } = instance;
            const before = db.select().from(schema.admissionPosition).all();
            expect(
              (
                await instance.admitDirectSystemCommand({
                  command: {
                    serviceName: service.name,
                    serviceVersion: service.version,
                    commandName: 'createReservation',
                    contractVersion: 1,
                    payload: '{}',
                    kind: 'system',
                  },
                })
              ).result._tag,
            ).toBe('Failure');
            expect(db.select().from(schema.admissionPosition).all()).toEqual(
              before,
            );
            const rows = [];
            for (const serviceIndex of [1, 2, 3, 4, 5, 6]) {
              const result = (
                await instance.getServiceCommand({ serviceIndex })
              ).result;
              if (result._tag !== 'Success' || result.success === null) {
                expect.fail('Expected retained Service command');
              }
              rows.push(result.success);
            }
            const ids = rows.map(row => row.id);
            expect(new Set(ids).size).toBe(6);
            expect(ids).toEqual([...ids].sort());
            expect(ids).toEqual(
              Array.from({ length: 6 }, () =>
                expect.stringMatching(
                  /^cmd_reservations_[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
                ),
              ),
            );
          }),
        );
      }),
    ));

  it.each(['Aggregate', 'Service'] as const)(
    'resumes %s UUIDv7 admission after compaction, eviction and an interrupted append',
    async family => {
      const systemId = getInstanceSystemId();
      const api = getNativeSystemApi(systemId);
      await Effect.runPromise(
        api.acceptSystemSpec().pipe(Effect.andThen(api.initialize())),
      );
      const aggregate = env.AGGREGATE_CHAIN.getByName(
        `ac_${systemId}/acc_restart/account`,
      );
      const service = env.SERVICE_CHAIN.getByName(
        `sc_${systemId}/reservations`,
      );
      const chain = family === 'Aggregate' ? aggregate : service;
      const progressTable =
        family === 'Aggregate' ? 'commandProgress' : 'admissionPosition';
      const indexColumn =
        family === 'Aggregate' ? 'admittedThroughIndex' : 'lastIndex';
      const compactedTable =
        family === 'Aggregate' ? 'commandProgress' : 'finalizedPosition';
      const tableRows = async (tableName: string) => {
        const { result }: IRpcEnvelope<IRepoTableData> =
          await chain.getRepoTableRows({ tableName });
        if (result._tag === 'Failure') expect.fail(JSON.stringify(result));
        return result.success.rows;
      };
      const aggregateCommand = {
        kind: 'system' as const,
        aggregateId: 'acc_restart',
        aggregateName: 'account',
        aggregateVersion: 1,
        commandName: 'expireAggregateReservation',
        contractVersion: 1,
        payload: JSON.stringify({ reservationId: 'arv_expired' }),
      };
      const serviceCommand = {
        kind: 'system' as const,
        serviceName: 'reservations',
        serviceVersion: 1,
        commandName: 'performReservationWork',
        contractVersion: 1,
        payload: JSON.stringify({
          reservationId: 'rsv_restart',
          expiresAt: 60_000,
          mode: 'noop',
        }),
      };
      const first =
        family === 'Aggregate'
          ? await aggregate.admitDirectSystemCommand({
              command: aggregateCommand,
            })
          : await service.admitDirectSystemCommand({ command: serviceCommand });
      if (first.result._tag === 'Failure') {
        expect.fail(JSON.stringify(first.result));
      }
      const firstId = first.result.success.id;
      const lastUuidV7 = firstId.slice(-36);
      expect((await chain.executeCommandsThrough(1)).result._tag).toBe(
        'Success',
      );
      await expect
        .poll(async () => {
          await chain.onAlarm();
          return tableRows(compactedTable);
        })
        .toMatchObject([{ compactedThroughIndex: 1 }]);
      if (family === 'Aggregate') await evictDurableObject(aggregate);
      else await evictDurableObject(service);
      const before = await tableRows(progressTable);
      expect(before).toMatchObject([{ [indexColumn]: 1, lastUuidV7 }]);

      // Interrupt the synchronous admission transaction after both writes succeeded.
      if (family === 'Aggregate') {
        await runInDurableObject(aggregate, ({ db }) => {
          expect(() =>
            db.transaction(tx => {
              expect(
                Effect.runSync(appendAggregateCommand(tx, aggregateCommand))
                  .aggregateIndex,
              ).toBe(2);
              throw new Error('interrupt append');
            }),
          ).toThrow('interrupt append');
        });
      } else {
        await runInDurableObject(service, ({ db }) => {
          expect(() =>
            db.transaction(tx => {
              expect(
                Effect.runSync(appendServiceCommand(tx, serviceCommand))
                  .serviceIndex,
              ).toBe(2);
              throw new Error('interrupt append');
            }),
          ).toThrow('interrupt append');
        });
      }
      expect(await tableRows(progressTable)).toEqual(before);
      expect(await tableRows('commands')).toEqual([]);
      const second =
        family === 'Aggregate'
          ? await aggregate.admitDirectSystemCommand({
              command: aggregateCommand,
            })
          : await service.admitDirectSystemCommand({ command: serviceCommand });
      if (second.result._tag === 'Failure') {
        expect.fail(JSON.stringify(second.result));
      }
      expect(second.result.success.id > firstId).toBe(true);
      expect(await tableRows(progressTable)).toMatchObject([
        { [indexColumn]: 2, lastUuidV7: second.result.success.id.slice(-36) },
      ]);
    },
  );

  it('rejects Actor, Agent and External input at both administrative command boundaries', async () => {
    const api = new SystemApi(getInstanceSystemId());
    for (const provenance of [
      { kind: 'system' },
      {
        kind: 'actor',
        actorName: 'viewer',
        actorVersion: 1,
        claims: {},
        nodeId: 'node_admin_rejection',
        sessionName: 'viewer',
        pushIndex: 1,
      },
      {
        kind: 'agent',
        agentName: 'expiry',
        agentVersion: 1,
      },
      {
        kind: 'external',
        originCommandId: 'cmd_parent',
        externalOutcome: {
          _tag: 'Success',
          success: null,
          recordedAt: new Date(),
        },
      },
    ]) {
      const common = {
        id: 'cmd_admin_rejection',
        commandName: 'unused',
        contractVersion: 1,
        payload: '{}',
        ...provenance,
      };
      const aggregate = {
        ...common,
        aggregateName: 'account',
        aggregateVersion: 1,
        aggregateId: 'acc_admin',
      };
      const service = {
        ...common,
        serviceName: 'reservations',
        serviceVersion: 1,
      };
      const aggregateResponse = await Reflect.apply(
        api.executeSystemAggregateCommand,
        api,
        [
          {
            args: [{ command: aggregate }],
            traceContext: null,
          },
        ],
      );
      const serviceResponse = await Reflect.apply(
        api.executeServiceCommand,
        api,
        [
          {
            args: [{ command: service }],
            traceContext: null,
          },
        ],
      );
      for (const response of [aggregateResponse, serviceResponse]) {
        expect(response.result).toMatchObject({
          _tag: 'Failure',
          failure: { code: 'system-api-arguments-invalid' },
        });
      }
    }
  });

  it('retains linked telemetry and refuses unusable responses', async () =>
    Effect.runPromise(
      Effect.gen(function* () {
        const api = getNativeSystemApi('sys_native');
        const inheritedHealthcheck = SystemApi.prototype.healthcheck;
        // Keep the inherited production method immutable and the temporary test shadow removable.
        Object.defineProperty(SystemApi.prototype, 'healthcheck', {
          value: inheritedHealthcheck,
          configurable: true,
          writable: true,
        });
        const healthcheck = vi.spyOn(SystemApi.prototype, 'healthcheck');
        try {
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

          healthcheck.mockRejectedValueOnce(
            new Error('Native invocation lost'),
          );
          expect(yield* api.healthcheck().pipe(Effect.flip)).toMatchObject({
            code: 'rpc-invocation-failed',
          });
          healthcheck.mockResolvedValueOnce(
            JSON.parse(
              '{"result":{"_tag":"Success","success":"ignored"},"link":{"invalid":true}}',
            ),
          );
          expect(yield* api.healthcheck().pipe(Effect.flip)).toMatchObject({
            code: 'rpc-invalid-response',
          });
        } finally {
          healthcheck.mockRestore();
        }
      }),
    ));
});

aggregateTest(
  'retires an Actor capability and an unspent ticket across removal and regrant',
  async () => {
    const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const aggregateId = 'acc_access';
    const source = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/${aggregateId}/account`,
    );
    const actor = system.aggregates.account.releases[1].actors.holder;
    const definition = {
      aggregateName: 'account',
      aggregateVersion: 1,
      actorName: actor.name,
      actorVersion: actor.version,
    };
    const aggregateSessionLock = makeAggregateSessionLock({
      ...definition,
      sessionName: 'reader',
      claimsSchema: actor.claimsSchema,
      models: actor.exposedModels,
      modelNames: Object.keys(actor.exposedModels),
      contracts: actor.contracts,
    });
    const identity = await new AggregateApi({
      systemName: system.name,
      ...definition,
    }).authenticate({
      aggregateId,
      credentials: { userId: 'arv_carol' },
    });
    const request = { sessionName: 'reader', aggregateSessionLock };
    const ticketRequest: { args: []; traceContext: null } = {
      args: [],
      traceContext: null,
    };
    const denied = {
      _tag: 'Failure',
      failure: { code: 'session-access-revoked' },
    };
    const initial = await identity.openSession(request);
    expect(
      (await initial.createWebSocketTicket(ticketRequest)).result,
    ).toMatchObject(denied);
    const change = {
      kind: 'system' as const,
      aggregateId,
      aggregateName: 'account',
      aggregateVersion: 1,
      commandName: 'changeAggregateReservation',
      contractVersion: 1,
    };
    const grant = {
      ...change,
      payload: JSON.stringify({
        reservationId: 'arv_carol',
        action: 'create',
        expiresAt: 1,
      }),
    };
    // The first release has already materialized the denied state. Grant access
    // in another release, and open immediately without waiting for its fanout.
    await source.admitDirectSystemCommand({
      command: { ...grant, aggregateVersion: 2 },
    });
    expect((await source.executeCommandsThrough(1)).result._tag).toBe(
      'Success',
    );
    const first = await identity.openSession(request);
    const issued = (await first.createWebSocketTicket(ticketRequest)).result;
    if (issued._tag !== 'Success') {
      expect.fail('Expected an active Actor grant');
    }
    expect(issued.success.grantId).toEqual(expect.any(String));
    const sameGrant = await identity.openSession(request);
    const live = (await sameGrant.createWebSocketTicket(ticketRequest)).result;
    if (live._tag !== 'Success') expect.fail('Expected an uninterrupted grant');
    expect(live.success.grantId).toBe(issued.success.grantId);
    const projection = env.AGGREGATE_ACTOR_VERSION_REPO.getByName(
      Effect.runSync(
        aggregateActorVersionRepoNameUtils.makeName({
          systemId: getInstanceSystemId(),
          ...definition,
          aggregateId,
          userId: 'arv_carol',
        }),
      ),
    );
    await projection.awaitStartup();
    await runDurableObjectAlarm(projection);
    await expect
      .poll(async () => (await projection.getInitializationStatus()).result)
      .toMatchObject({ success: { status: 'ready' } });
    const originalNode = {
      nodeId: 'node_holder',
      expectedGrantId: issued.success.grantId!,
    };
    const baseline = (
      await first.getSnapshot({
        args: [originalNode],
        traceContext: null,
      })
    ).result;
    expect(baseline).toMatchObject({
      success: { aggregateIndex: 1, grantId: issued.success.grantId },
    });
    if (baseline._tag !== 'Success') {
      expect.fail('Expected the initial snapshot');
    }
    const cursor = {
      type: 'resume',
      nodeId: 'node_holder',
      outcomeIndex: 0,
      aggregateIndex: 1,
      dispositionChainHash: baseline.success.dispositionChainHash,
    };
    const unchecked = await connectActorSocket(systemRepo, live.success.ticket);
    unchecked.socket.send(
      JSON.stringify({ ...cursor, nodeId: 'node_without_snapshot' }),
    );
    await expect
      .poll(() => unchecked.frames.at(-1))
      .toMatchObject({
        type: 'state-required',
        reason: 'node-producer-not-registered',
      });
    const reconnect = (await sameGrant.createWebSocketTicket(ticketRequest))
      .result;
    if (reconnect._tag !== 'Success') expect.fail(JSON.stringify(reconnect));
    const interrupted = await connectActorSocket(
      systemRepo,
      reconnect.success.ticket,
    );
    const resume = JSON.stringify(cursor);
    // Failure arriving inside a replay envelope must leave access retryable.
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
    const unavailable = await identity.openSession(request);
    expect(
      (await unavailable.createWebSocketTicket(ticketRequest)).result,
    ).toMatchObject({ failure: { code: 'session-access-unavailable' } });
    interrupted.socket.send(resume);
    await expect
      .poll(() => interrupted.closed.at(0))
      .toEqual({
        code: 1011,
        reason: 'session-access-unavailable',
      });
    expect(interrupted.frames.at(-1)?.type).toBe('ready');
    outage.mockRestore();
    const resumed = (await first.createWebSocketTicket(ticketRequest)).result;
    if (resumed._tag !== 'Success') expect.fail(JSON.stringify(resumed));
    expect(resumed.success.grantId).toBe(issued.success.grantId);
    const { socket, frames, closed } = await connectActorSocket(
      systemRepo,
      resumed.success.ticket,
    );
    socket.send(resume);
    await expect.poll(() => frames.at(-1)?.type).toBe('replay-complete');
    const waiting = (await first.createWebSocketTicket(ticketRequest)).result;
    if (waiting._tag !== 'Success') {
      expect.fail('Expected another ticket for this grant');
    }
    const lagging = await connectActorSocket(
      systemRepo,
      waiting.success.ticket,
    );
    // Pause one authenticated replay during its Archive lookup, before it fixes
    // the page boundary. Original execution and live delivery must keep moving.
    const gate = Promise.withResolvers<void>();
    const releaseSnapshot = Promise.withResolvers<void>();
    const getCheckpoint = AggregateActorHistory.prototype.getCheckpoint;
    const pending = vi
      .spyOn(AggregateActorHistory.prototype, 'getCheckpoint')
      .mockImplementationOnce(function (this: AggregateActorHistory, index) {
        return Effect.promise(() => gate.promise).pipe(
          Effect.andThen(getCheckpoint.call(this, index)),
        );
      });
    try {
      lagging.socket.send(resume);
      await expect.poll(() => pending.mock.calls.length).toBeGreaterThan(0);
      await source.admitDirectSystemCommand({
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
      await expect
        .poll(() => frames.at(-1))
        .toMatchObject({ type: 'commands', commands: [{ aggregateIndex: 2 }] });
      // The snapshot already passed its check. Delay the reply until after removal.
      const register = sessionAccess.registerSessionNode;
      let checked = false;
      vi.spyOn(sessionAccess, 'registerSessionNode').mockImplementationOnce(
        props =>
          register(props).pipe(
            Effect.tap(() =>
              Effect.promise(() => {
                checked = true;
                return releaseSnapshot.promise;
              }),
            ),
          ),
      );
      const checkedSnapshot = first.getSnapshot({
        args: [{ nodeId: 'node_holder' }],
        traceContext: null,
      });
      await expect.poll(() => checked).toBe(true);
      await source.admitDirectSystemCommand({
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
      releaseSnapshot.resolve();
      expect((await checkedSnapshot).result).toMatchObject({
        success: { aggregateIndex: 2 },
      });
      const revoked = await identity.openSession(request);
      expect(
        (await revoked.createWebSocketTicket(ticketRequest)).result,
      ).toMatchObject(denied);
      await source.admitDirectSystemCommand({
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
        (
          await source.admitDirectSystemCommand({
            command: { ...grant, aggregateVersion: 2 },
          })
        ).result,
      ).toMatchObject({ _tag: 'Success' });
      expect((await source.executeCommandsThrough(5)).result._tag).toBe(
        'Success',
      );
      // A v1 admission must see the v2 regrant even if background replay still lags.
      const fresh = await identity.openSession(request);

      expect(
        (await first.createWebSocketTicket(ticketRequest)).result,
      ).toMatchObject(denied);
      expect(
        (
          await first.getSnapshot({
            args: [{ nodeId: null }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject(denied);
      expect(
        (
          await first.registerNode({
            args: [
              {
                nodeId: 'node_new',
                create: true,
                expectedGrantId: issued.success.grantId!,
              },
            ],
            traceContext: null,
          })
        ).result,
      ).toMatchObject(denied);
      expect(
        (
          await first.getBrowserCommands({
            args: [
              {
                aggregateVersion: 1,
                afterAggregateIndex: 1,
                nodeId: 'node_holder',
              },
            ],
            traceContext: null,
          })
        ).result,
      ).toMatchObject(denied);
      const stale = await systemRepo.fetch(
        new Request(
          `https://tickets.example/ws-aggregate-session-commands?ticket=${issued.success.ticket}`,
          { headers: { Upgrade: 'websocket' } },
        ),
      );
      expect(stale.status).toBe(401);
      const replacement = (await fresh.createWebSocketTicket(ticketRequest))
        .result;
      if (replacement._tag !== 'Success') {
        expect.fail(JSON.stringify(replacement));
      }
      expect(replacement.success.grantId).toEqual(expect.any(String));
      expect(replacement.success.grantId).not.toBe(issued.success.grantId);
      expect(
        (
          await source.getSessionGrant({
            actorName: 'holder',
            userId: 'arv_carol',
            aggregateVersion: 1,
            grantId: replacement.success.grantId!,
          })
        ).result,
      ).toMatchObject({ success: { startedAt: 5 } });
      expect(
        (
          await fresh.registerNode({
            args: [{ ...originalNode, create: false }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject(denied);
      const freshNode = {
        nodeId: 'node_new',
        expectedGrantId: replacement.success.grantId!,
      };
      const freshCursor = {
        aggregateVersion: 1,
        afterAggregateIndex: 5,
        nodeId: freshNode.nodeId,
      };
      const staleSnapshot = vi
        .spyOn(AggregateActorVersionRepo.prototype, 'getSnapshot')
        .mockResolvedValueOnce({
          result: baseline,
          telemetry: emptyTelemetryBatch(),
        });
      expect(
        (await fresh.getSnapshot({ args: [freshNode], traceContext: null }))
          .result,
      ).toMatchObject({ failure: { code: 'session-grant-snapshot-required' } });
      staleSnapshot.mockRestore();
      expect(
        (
          await fresh.getBrowserCommands({
            args: [freshCursor],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ failure: { code: 'node-producer-not-registered' } });
      expect(
        (
          await fresh.getBrowserCommands({
            args: [{ ...freshCursor, afterAggregateIndex: 1 }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ failure: { code: 'session-grant-snapshot-required' } });
      expect(
        (
          await fresh.getSnapshot({
            args: [{ ...freshNode, nodeId: originalNode.nodeId }],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({
        failure: { code: 'node-admission-identity-mismatch' },
      });
      await expect
        .poll(
          async () =>
            (
              await fresh.getSnapshot({
                args: [freshNode],
                traceContext: null,
              })
            ).result,
        )
        .toMatchObject({
          success: {
            aggregateIndex: 5,
            grantId: replacement.success.grantId,
            resources: expect.arrayContaining([
              expect.objectContaining({ id: 'arv_during' }),
              expect.objectContaining({ id: 'arv_earlier' }),
            ]),
          },
        });
      expect(
        (
          await fresh.getBrowserCommands({
            args: [freshCursor],
            traceContext: null,
          })
        ).result,
      ).toMatchObject({ success: { commands: [], tip: 5 } });
    } finally {
      releaseSnapshot.resolve();
      gate.resolve();
      pending.mockRestore();
    }
    await expect
      .poll(() => closed.at(0))
      .toEqual({ code: 4003, reason: 'session-access-revoked' });
    await expect
      .poll(() => lagging.closed.at(0))
      .toEqual({ code: 4003, reason: 'session-access-revoked' });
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

aggregateTest(
  'forwards retained Aggregate Actor admissions once with only their trusted headers',
  async () => {
    const systemRepo = env.NATIVE_TEST_SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const actor = system.aggregates.account.releases[1].actors.viewer;
    const actorLock = Schema.decodeUnknownSync(
      SessionAdmissionSchema.members[0].fields.aggregateSessionLock,
    )(
      makeAggregateSessionLock({
        aggregateName: 'account',
        aggregateVersion: 1,
        actorName: actor.name,
        actorVersion: actor.version,
        sessionName: 'reader',
        claimsSchema: actor.claimsSchema,
        models: actor.exposedModels,
        modelNames: Object.keys(actor.exposedModels),
        contracts: actor.contracts,
      }),
      { onExcessProperty: 'error' },
    );
    const actorClaims = {
      aggregateId: 'acc_forwarded',
      userId: '雪/../viewer',
    };
    const path = '/ws-aggregate-session-commands';
    const forwarded: { key: object; request: Request }[] = [];
    vi.spyOn(AggregateActorVersionChain.prototype, 'fetch').mockImplementation(
      async function (this: AggregateActorVersionChain, request: Request) {
        forwarded.push({ key: this.key, request });
        return new Response('Aggregate Actor forwarded', { status: 200 });
      },
    );
    const api = new AggregateApi({
      systemName: system.name,
      aggregateName: 'account',
      aggregateVersion: 1,
      actorName: actor.name,
      actorVersion: actor.version,
    });
    const authenticatedActor = await api.authenticate({
      aggregateId: 'acc_forwarded',
      credentials: { userId: '雪/../viewer' },
    });
    const session = await authenticatedActor.openSession({
      sessionName: actorLock.sessionName,
      aggregateSessionLock: actorLock,
    });
    const issued = await session.createWebSocketTicket({
      args: [],
      traceContext: null,
    });
    if (issued.result._tag !== 'Success') {
      expect.fail('Expected an authenticated Aggregate Actor ticket');
    }
    const ticket = issued.result.success.ticket;
    const url = `https://tickets.example${path}?ticket=${ticket}`;
    const request = new Request(url, {
      headers: {
        Upgrade: 'websocket',
        'x-zerospin-origin': 'caller-origin',
        'x-zerospin-claims': 'caller-claims',
        'x-zerospin-producer': 'caller-node',
        'x-zerospin-unissued': 'caller-authority',
        'x-forward-test': 'retained',
      },
    });
    expect((await systemRepo.fetch(request)).status).toBe(200);
    expect(forwarded).toHaveLength(1);
    const [received] = forwarded;
    if (received === undefined) {
      expect.fail('Expected the addressed Chain fetch');
    }
    expect(received.key).toEqual({
      systemId: getInstanceSystemId(),
      aggregateName: 'account',
      aggregateVersion: 1,
      aggregateId: 'acc_forwarded',
      actorName: actor.name,
      actorVersion: actor.version,
      userId: actorClaims.userId,
    });
    const forwardedUrl = new URL(received.request.url);
    expect(forwardedUrl.pathname).toBe(path);
    expect(forwardedUrl.search).toBe('');
    expect(received.request.url).not.toContain(ticket);
    expect(received.request.headers.get('x-forward-test')).toBe('retained');
    expect(
      Object.fromEntries(
        Array.from(received.request.headers).filter(([name]) =>
          name.startsWith('x-zerospin-'),
        ),
      ),
    ).toEqual({
      'x-zerospin-claims': expect.any(String),
      'x-zerospin-producer': 'null',
      'x-zerospin-aggregate-session-lock': JSON.stringify(actorLock),
    });
    expect(
      JSON.parse(received.request.headers.get('x-zerospin-claims')!),
    ).toEqual(actorClaims);
    expect((await systemRepo.fetch(new Request(request))).status).toBe(401);
    expect(forwarded).toHaveLength(1);
  },
);

aggregateTest(
  'imports an updated Aggregate resource and a deletion after both were staged on an earlier page',
  async () => {
    const systemId = getInstanceSystemId();
    const key = {
      systemId,
      aggregateName: 'account',
      aggregateVersion: 1,
      aggregateId: 'acc_import',
      actorName: 'viewer',
      actorVersion: 1,
      userId: 'reader',
    };
    const systemRepo = env.SYSTEM_REPO.getByName('system');
    expect(
      (
        await systemRepo.registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const source = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_import/account`,
    );
    async function changeReservation(
      reservationId: string,
      action: 'create' | 'update' | 'delete',
      expiresAt: number,
    ) {
      expect(
        (
          await source.admitDirectSystemCommand({
            command: {
              kind: 'system',
              aggregateId: key.aggregateId,
              aggregateName: key.aggregateName,
              aggregateVersion: key.aggregateVersion,
              commandName: 'changeAggregateReservation',
              contractVersion: 1,
              payload: JSON.stringify({ reservationId, action, expiresAt }),
            },
          })
        ).result._tag,
      ).toBe('Success');
    }
    for (let index = 1; index <= 65; index++) {
      await changeReservation(`arv_page${index}`, 'create', 100);
    }
    expect((await source.executeCommandsThrough(65)).result._tag).toBe(
      'Success',
    );
    const actor = env.AGGREGATE_ACTOR_VERSION_REPO.getByName(
      Effect.runSync(aggregateActorVersionRepoNameUtils.makeName(key)),
    );
    // Drive one import page at a time while the original commands change the source.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    await actor.awaitStartup();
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
    await changeReservation('arv_page1', 'update', 200);
    await changeReservation('arv_page2', 'delete', 0);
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

aggregateTest(
  'preserves authenticated Aggregate identity and later authorization when diagnostic delivery fails',
  async () => {
    const spec = makeSystemSpec({ system });
    expect(
      (await env.SYSTEM_REPO.getByName('system').registerSystemSpec({ spec }))
        .result._tag,
    ).toBe('Success');
    const batches: ITelemetryBatch[] = [];
    const telemetry = Effect.runSync(
      WorkerTelemetry.pipe(Effect.provide(WorkerTelemetryLive)),
    );
    vi.spyOn(telemetry, 'emit').mockImplementation(({ batch }) => {
      batches.push(batch);
      return Effect.die(new Error('Fixture diagnostic delivery unavailable'));
    });
    const actor = system.aggregates.account.releases[1].actors.viewer;
    const definition = {
      aggregateName: 'account',
      aggregateVersion: 1,
      actorName: 'viewer',
      actorVersion: 1,
      sessionName: 'reader',
      claimsSchema: actor.claimsSchema,
      models: actor.exposedModels,
      modelNames: Object.keys(actor.exposedModels),
      contracts: actor.contracts,
    };
    const lock = makeAggregateSessionLock(definition);
    const api = new AggregateApi({
      systemName: system.name,
      aggregateName: 'account',
      aggregateVersion: 1,
      actorName: 'viewer',
      actorVersion: 1,
    });
    const originalSnapshot = AggregateActorVersionRepo.prototype.getSnapshot;
    const snapshotRead = vi
      .spyOn(AggregateActorVersionRepo.prototype, 'getSnapshot')
      .mockImplementation(function (this: AggregateActorVersionRepo, props) {
        expect(this.key).toEqual({
          systemId: getInstanceSystemId(),
          aggregateId: 'acc_admitted',
          aggregateName: 'account',
          aggregateVersion: 1,
          actorName: 'viewer',
          actorVersion: 1,
          userId: 'reader/../space',
        });
        return originalSnapshot.call(this, props);
      });
    for (const { credentials, code } of [
      {
        credentials: { userId: 'refused' },
        code: 'aggregate-authentication-failed',
      },
      {
        credentials: { userId: 'mismatched' },
        code: 'identity-aggregate-id-mismatch',
      },
      {
        credentials: { userId: 'reader', extra: true },
        code: 'authentication-credentials-invalid',
      },
    ]) {
      const authenticatedActor = await api.authenticate({
        aggregateId: 'acc_admitted',
        credentials,
      });
      const refused = await authenticatedActor.openSession({
        sessionName: lock.sessionName,
        aggregateSessionLock: lock,
      });
      const snapshot = await refused.getSnapshot({
        args: [{ nodeId: null }],
        traceContext: null,
      });
      expect(snapshot).toMatchObject({
        result: { _tag: 'Failure', failure: { code } },
      });
      if (code === 'aggregate-authentication-failed') {
        const admissionSpan = batches
          .flatMap(batch => batch.spans)
          .find(
            span =>
              span.name === 'AggregateApi.authenticate' &&
              span.status === 'error',
          );
        expect(admissionSpan?.attributes?.['error.cause']).toContain(
          'fixture-aggregate-authentication-refused',
        );
        if (process.env['ZEROSPIN_PROFILE'] === '1') {
          expect(
            JSON.stringify(admissionSpan?.attributes?.['function.exit']),
          ).toContain('fixture-aggregate-authentication-refused');
        } else {
          expect(admissionSpan?.attributes?.['function.exit']).toBeUndefined();
        }
        expect(snapshot).not.toHaveProperty('result.failure.cause');
        expect(JSON.stringify(snapshot.result)).not.toContain(
          'Fixture diagnostic delivery unavailable',
        );
      }
    }
    expect(snapshotRead).not.toHaveBeenCalled();
    const authenticatedActor = await api.authenticate({
      aggregateId: 'acc_admitted',
      credentials: { userId: 'reader/../space' },
    });
    const session = await authenticatedActor.openSession({
      sessionName: lock.sessionName,
      aggregateSessionLock: lock,
    });
    const projectionRepo = env.AGGREGATE_ACTOR_VERSION_REPO.getByName(
      Effect.runSync(
        aggregateActorVersionRepoNameUtils.makeName({
          systemId: getInstanceSystemId(),
          aggregateId: 'acc_admitted',
          aggregateName: 'account',
          aggregateVersion: 1,
          actorName: 'viewer',
          actorVersion: 1,
          userId: 'reader/../space',
        }),
      ),
    );
    await projectionRepo.awaitStartup();
    await runDurableObjectAlarm(projectionRepo);
    await expect
      .poll(async () => (await projectionRepo.getInitializationStatus()).result)
      .toMatchObject({
        success: { status: 'ready' },
      });
    expect(
      await session.getSnapshot({
        args: [{ nodeId: null }],
        traceContext: null,
      }),
    ).toMatchObject({
      result: {
        _tag: 'Success',
        success: {
          aggregateId: 'acc_admitted',
          aggregateName: 'account',
          aggregateVersion: 1,
          sessionName: 'reader',
          actorName: 'viewer',
          actorVersion: 1,
          claims: { aggregateId: 'acc_admitted', userId: 'reader/../space' },
          aggregateIndex: 0,
          resources: [],
        },
      },
    });
    const unavailable = new AggregateApi({
      systemName: system.name,
      aggregateName: 'account',
      aggregateVersion: 2,
      actorName: 'viewer',
      actorVersion: 1,
    });
    const unavailableAccess = await unavailable.authenticate({
      aggregateId: 'acc_admitted',
      credentials: { userId: 'reader/../space' },
    });
    const unavailableSession = await unavailableAccess.openSession({
      sessionName: lock.sessionName,
      aggregateSessionLock: lock,
    });
    expect(
      await unavailableSession.getSnapshot({
        args: [{ nodeId: null }],
        traceContext: null,
      }),
    ).toMatchObject({
      result: {
        _tag: 'Failure',
        failure: {
          code: 'identity-aggregate-unavailable',
          message: expect.stringContaining(
            'Refresh the page to load the latest app.',
          ),
        },
      },
    });
    expect(
      await session.getBrowserCommands({
        args: [{ aggregateVersion: 2, afterAggregateIndex: 0 }],
        traceContext: null,
      }),
    ).toMatchObject({
      result: {
        _tag: 'Failure',
        failure: {
          code: 'aggregate-version-unavailable',
          message:
            'The requested version is not available through this capability',
        },
      },
    });
    for (const { sessionName, aggregateSessionLock, code } of [
      {
        sessionName: 'reader',
        aggregateSessionLock: makeAggregateSessionLock({
          ...definition,
          actorName: 'auditor',
        }),
        code: 'actor-capability-mismatch',
      },
      {
        sessionName: 'refused',
        aggregateSessionLock: { ...lock, sessionName: 'refused' },
        code: 'aggregate-authorization-failed',
      },
    ]) {
      const refused = await authenticatedActor.openSession({
        sessionName,
        aggregateSessionLock,
      });
      expect(
        await refused.getSnapshot({
          args: [{ nodeId: null }],
          traceContext: null,
        }),
      ).toMatchObject({
        result: { _tag: 'Failure', failure: { code } },
      });
    }
    expect(snapshotRead).toHaveBeenCalledTimes(1);
    const projectionKey = {
      systemId: getInstanceSystemId(),
      aggregateId: 'acc_admitted',
      aggregateName: 'account',
      aggregateVersion: 1,
      actorName: 'viewer',
      actorVersion: 1,
      userId: 'reader/../space',
    };
    const claims = { aggregateId: 'acc_admitted', userId: 'reader/../space' };
    const request = {
      aggregateId: projectionKey.aggregateId,
      aggregateName: projectionKey.aggregateName,
      actorName: projectionKey.actorName,
      actorVersion: projectionKey.actorVersion,
      claims,
      sessionName: 'reader',
      nodeId: 'node_private',
    };
    const projection = env.AGGREGATE_ACTOR_VERSION_REPO.getByName(
      Effect.runSync(
        aggregateActorVersionRepoNameUtils.makeName(projectionKey),
      ),
    );
    await runInDurableObject(projection, async instance => {
      expect(
        (await instance.getSnapshot({ ...request, actorVersion: 2 })).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'projection-state-owner-mismatch' },
      });
    });
    const history = env.AGGREGATE_ACTOR_VERSION_CHAIN.getByName(
      Effect.runSync(
        aggregateActorVersionChainNameUtils.makeName(projectionKey),
      ),
    );
    expect(
      (
        await history.appendExposedCommands({
          sourceKey: projectionKey,
          commands: [
            {
              id: 'cmd_private_completion',
              commandName: 'changeAggregateReservation',
              aggregateIndex: 1,
              dispositionChainHash: '1'.repeat(64),
              delta: { upserted: [], deleted: [] },
              commandResolution: {
                nodeId: request.nodeId,
                pushIndex: 1,
                sessionName: request.sessionName,
                claims: { ...claims, department: 'finance' },
                failure: {
                  _tag: 'ZerospinError',
                  code: 'fixture-private-completion',
                  message: 'Private completion',
                  status: null,
                  extra: null,
                },
              },
            },
          ],
        })
      ).result._tag,
    ).toBe('Success');
    const recovery = {
      nodeId: request.nodeId,
      actorName: request.actorName,
      actorVersion: request.actorVersion,
      claims: { ...claims, department: 'finance' },
      sessionName: request.sessionName,
      throughAggregateIndex: 1,
    };
    expect((await history.getResolvedThrough(recovery)).result).toEqual({
      _tag: 'Success',
      success: 1,
    });
    expect(
      (
        await history.getResolvedThrough({
          ...recovery,
          claims: { ...claims, department: 'support' },
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'node-recovery-caller-mismatch' },
    });
    const replay = {
      afterAggregateIndex: 0,
      afterPushIndex: 0,
      nodeId: request.nodeId,
      definition: {
        name: request.sessionName,
        actorName: recovery.actorName,
        actorVersion: recovery.actorVersion,
        claims: recovery.claims,
        modelNames: [],
      },
    };
    await runInDurableObject(history, async instance => {
      expect((await instance.getBrowserCommands(replay)).result).toMatchObject({
        _tag: 'Success',
        success: {
          commands: [{ failure: { code: 'fixture-private-completion' } }],
          pushThrough: 1,
        },
      });
      expect(
        (await instance.getBrowserCommands({ ...replay, nodeId: 'node_other' }))
          .result,
      ).toMatchObject({
        _tag: 'Success',
        success: { commands: [{ failure: null }], pushThrough: 0 },
      });
    });
    const socketResponse = await history.fetch(
      new Request('https://actor.example/observe', {
        headers: {
          Upgrade: 'websocket',
          'x-zerospin-claims': JSON.stringify(claims),
          'x-zerospin-producer': JSON.stringify('node_socket'),
          'x-zerospin-aggregate-session-lock': JSON.stringify(lock),
        },
      }),
    );
    expect(socketResponse.status).toBe(101);
    const socket = socketResponse.webSocket;
    if (socket === null) expect.fail('Expected an Actor WebSocket');
    const frames: (typeof AggregateSocketServerMessageSchema.Type)[] = [];
    socket.addEventListener('message', event => {
      frames.push(
        Schema.decodeUnknownSync(
          Schema.fromJsonString(AggregateSocketServerMessageSchema),
        )(event.data, { onExcessProperty: 'error' }),
      );
    });
    socket.accept();
    try {
      await expect.poll(() => frames.at(-1)?.type).toBe('ready');
      socket.send(
        JSON.stringify({
          type: 'resume',
          nodeId: 'node_socket',
          aggregateIndex: 1,
          dispositionChainHash: '1'.repeat(64),
          outcomeIndex: 0,
        }),
      );
      await expect
        .poll(() => frames.at(-1))
        .toEqual({
          type: 'replay-complete',
          aggregateIndex: 1,
          dispositionChainHash: '1'.repeat(64),
          outcomeIndex: 0,
        });
      socket.send(
        JSON.stringify({
          type: 'pushAggregateCommand',
          command: {
            commandName: 'changeAggregateReservation',
            contractVersion: 1,
            payload: '{}',
            aggregateId: projectionKey.aggregateId,
            aggregateName: projectionKey.aggregateName,
            aggregateVersion: projectionKey.aggregateVersion,
            kind: 'actor',
            actorName: projectionKey.actorName,
            actorVersion: projectionKey.actorVersion,
            claims: { ...claims, department: 'forged' },
            nodeId: 'node_socket',
            sessionName: request.sessionName,
            pushIndex: 1,
          },
        }),
      );
      await expect
        .poll(() => frames.at(-1))
        .toMatchObject({
          type: 'aggregateCommandAdmissionFailed',
          failure: { code: 'aggregate-session-command-identity-mismatch' },
        });
    } finally {
      socket.close(1000, 'Actor check complete');
    }
    const spans = batches.flatMap(batch => batch.spans);
    expect(spans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'AggregateApi.authenticate',
          status: 'ok',
        }),
        expect.objectContaining({
          name: 'AggregateApi.authenticate',
          status: 'error',
        }),
        expect.objectContaining({
          name: 'AggregateApi.authenticateAggregateClaims',
        }),
        expect.objectContaining({
          name: 'AggregateVersionRepo.authorizeAggregateSession',
        }),
      ]),
    );
  },
);

aggregateTest(
  'executes the declared Service read and returns its Aggregate command outcome while the callback still awaits cleanup',
  async () => {
    const spec = makeSystemSpec({ system });
    expect(
      (await env.SYSTEM_REPO.getByName('system').registerSystemSpec({ spec }))
        .result._tag,
    ).toBe('Success');
    const chain = env.AGGREGATE_CHAIN.getByName(
      `ac_${getInstanceSystemId()}/acc_count/account`,
    );
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_count/account/1`,
    );
    // Preserve the same submitting row that survives a lost admission reply.
    await runInDurableObject(repo, (_, { storage }) => {
      storage.sql.exec(
        'CREATE TRIGGER hold_submission BEFORE DELETE ON externalInvocations BEGIN SELECT RAISE(IGNORE); END',
      );
    });
    try {
      const result = await chain.executeDirectSystemCommand({
        command: {
          kind: 'system',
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
        success: { result: { _tag: 'Success' } },
      });
      const child = (await chain.getAggregateCommand({ aggregateIndex: 2 }))
        .result;
      if (
        child._tag !== 'Success' ||
        child.success?.kind !== 'system' ||
        !child.success.externalOrigin
      ) {
        throw new Error(
          'Expected the admitted completeCount command with its external origin',
        );
      }
      expect(child.success).toMatchObject({
        commandName: 'completeCount',
        payload: '{"count":0}',
        outcome: { result: { _tag: 'Success' } },
      });
      expect(
        (await repo.inspectInvocation(child.success.externalOrigin)).result,
      ).toMatchObject({
        success: {
          invocation: {
            status: 'submitting',
            submission: {
              ...child.success.externalOrigin,
              command: { commandName: 'completeCount' },
              failure: null,
            },
          },
        },
      });
    } finally {
      await runInDurableObject(repo, (_, { storage }) => {
        storage.sql.exec('DROP TRIGGER hold_submission');
      });
    }
    await expect(
      async () =>
        await env.INSTANCE_ROUTER.getExternalServiceApi(
          'countReservations',
          'undeclared',
        ),
    ).rejects.toThrow('not granted');
  },
);

aggregateTest(
  'denies an owner release without a private Aggregate API grant',
  async () => {
    const spec = makeSystemSpec({ system });
    expect(
      (await env.SYSTEM_REPO.getByName('system').registerSystemSpec({ spec }))
        .result._tag,
    ).toBe('Success');
    await expect(
      async () =>
        await env.INSTANCE_ROUTER.getAggregateApi({
          aggregateName: 'account',
          aggregateVersion: 1,
          aggregateId: 'acc_private',
        }),
    ).rejects.toThrow('not granted');
  },
);

serviceTest(
  'reads an Aggregate release through the private Instance router from a Service release',
  async () => {
    const spec = makeSystemSpec({ system });
    expect(
      getReleaseDependencies(spec, {
        serviceName: 'reservations',
        serviceVersion: 1,
      }),
    ).toContainEqual({
      binding: 'read',
      release: { aggregateName: 'account', aggregateVersion: 1 },
      method: 'countReservations',
    });
    expect(
      (await env.SYSTEM_REPO.getByName('system').registerSystemSpec({ spec }))
        .result._tag,
    ).toBe('Success');
    using account = await env.INSTANCE_ROUTER.getAggregateApi({
      aggregateName: 'account',
      aggregateVersion: 1,
      aggregateId: 'acc_service_read',
    });
    await expect(async () => await account.accountSummary!({})).rejects.toThrow(
      'does not implement',
    );
    expect(await account.countReservations!('all')).toEqual({
      result: {
        _tag: 'Success',
        success: {
          count: 0,
          fields: ['findFirst', 'findFirstOrThrow', 'findMany', 'models'],
        },
      },
    });
  },
);

serviceTest(
  'authenticates Service credentials and preserves owner authorization when diagnostic delivery fails',
  async () => {
    const spec = makeSystemSpec({ system });
    expect(
      (await env.SYSTEM_REPO.getByName('system').registerSystemSpec({ spec }))
        .result._tag,
    ).toBe('Success');
    const batches: ITelemetryBatch[] = [];
    const telemetry = Effect.runSync(
      WorkerTelemetry.pipe(Effect.provide(WorkerTelemetryLive)),
    );
    vi.spyOn(telemetry, 'emit').mockImplementation(({ batch }) => {
      batches.push(batch);
      return Effect.die(new Error('Fixture diagnostic delivery unavailable'));
    });
    const actor = system.services.reservations.releases[1].actors.operator;
    const claims = { userId: 'service reader', department: 'finance' };
    const lock = makeServiceSessionLock({
      kind: 'service',
      serviceName: 'reservations',
      serviceVersion: 1,
      actorName: 'operator',
      actorVersion: 1,
      sessionName: 'operator',
      claimsSchema: actor.claimsSchema,
      contracts: actor.contracts,
      models: actor.exposedModels,
      modelNames: Object.keys(actor.exposedModels),
    });
    const api = new ServiceApi({
      systemName: system.name,
      serviceName: 'reservations',
      serviceVersion: 1,
    });
    const originalSnapshot = ServiceActorVersionRepo.prototype.getSnapshot;
    const snapshotRead = vi
      .spyOn(ServiceActorVersionRepo.prototype, 'getSnapshot')
      .mockImplementation(function (this: ServiceActorVersionRepo, props) {
        expect(this.key).toEqual({
          systemId: getInstanceSystemId(),
          serviceName: 'reservations',
          serviceVersion: 1,
          actorName: 'operator',
          actorVersion: 1,
          userId: 'service reader',
        });
        return originalSnapshot.call(this, props);
      });
    const malformed = await api.admit({
      actorName: 'operator',
      actorVersion: 1,
      credentials: { passcode: 2468 },
    });
    const refused = await malformed.authorize({
      sessionName: lock.sessionName,
      serviceSessionLock: lock,
    });
    expect(
      await refused.getSnapshot({
        args: [{ nodeId: null }],
        traceContext: null,
      }),
    ).toMatchObject({
      result: {
        _tag: 'Failure',
        failure: { code: 'authentication-credentials-invalid' },
      },
    });
    expect(snapshotRead).not.toHaveBeenCalled();
    const access = await api.admit({
      actorName: 'operator',
      actorVersion: 1,
      credentials: { passcode: '2468' },
    });
    const session = await access.authorize({
      sessionName: lock.sessionName,
      serviceSessionLock: lock,
    });
    const projectionRepo = env.SERVICE_ACTOR_VERSION_REPO.getByName(
      Effect.runSync(
        serviceActorVersionRepoNameUtils.makeName({
          systemId: getInstanceSystemId(),
          serviceName: 'reservations',
          serviceVersion: 1,
          actorName: 'operator',
          actorVersion: 1,
          userId: 'service reader',
        }),
      ),
    );
    await projectionRepo.awaitStartup();
    await runDurableObjectAlarm(projectionRepo);
    await expect
      .poll(async () => (await projectionRepo.getInitializationStatus()).result)
      .toMatchObject({
        success: { status: 'ready' },
      });
    expect(
      await session.getSnapshot({
        args: [{ nodeId: null }],
        traceContext: null,
      }),
    ).toMatchObject({
      result: {
        _tag: 'Success',
        success: {
          serviceName: 'reservations',
          serviceVersion: 1,
          actorName: 'operator',
          actorVersion: 1,
          sessionName: 'operator',
          claims,
          serviceIndex: 0,
          resources: [],
        },
      },
    });
    for (const { sessionName, serviceSessionLock, code } of [
      {
        sessionName: 'operator',
        serviceSessionLock: { ...lock, actorName: 'auditor', contracts: {} },
        code: 'service-actor-target-mismatch',
      },
      {
        sessionName: 'refused',
        serviceSessionLock: { ...lock, sessionName: 'refused' },
        code: 'service-authorization-failed',
      },
    ]) {
      const refused = await access.authorize({
        sessionName,
        serviceSessionLock,
      });
      expect(
        await refused.getSnapshot({
          args: [{ nodeId: null }],
          traceContext: null,
        }),
      ).toMatchObject({
        result: { _tag: 'Failure', failure: { code } },
      });
    }
    expect(snapshotRead).toHaveBeenCalledTimes(1);
    const spans = batches.flatMap(batch => batch.spans);
    expect(spans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'ServiceApi.admit', status: 'ok' }),
        expect.objectContaining({ name: 'ServiceApi.admit', status: 'error' }),
        expect.objectContaining({
          name: 'ServiceApi.authenticateServiceClaims',
        }),
        expect.objectContaining({
          name: 'ServiceVersionRepo.authorizeServiceSession',
        }),
      ]),
    );
  },
);

aggregateTest(
  'preserves actual authorization command backpressure while normalizing authored copies of its code',
  async () => {
    expect(
      (
        await env.SYSTEM_REPO.getByName('system').registerSystemSpec({
          spec: makeSystemSpec({ system }),
        })
      ).result._tag,
    ).toBe('Success');
    const repo = env.AGGREGATE_VERSION_REPO.getByName(
      `avr_${getInstanceSystemId()}/acc_authorization_pressure/account/1`,
    );
    const original = system.aggregates.account.releases[1];
    for (const mode of ['framework', 'forged', 'copied'] as const) {
      const viewer = makeAggregateActorRelease(
        { name: 'viewer' },
        {
          version: 1,
          db: original.actors.viewer.db,
          exposedModels: original.actors.viewer.exposedModels,
          authentication: original.actors.viewer.authentication,
          selections: {},
          contracts: {},
          authorize: ({ executeCommand }) => {
            if (mode === 'forged') {
              return Effect.fail(
                makeZerospinError('aggregate-admission-backlog-full'),
              );
            }
            const execution = executeCommand({
              commandName: 'changeAggregateReservation',
              contractVersion: 1,
              payload: {
                reservationId: 'arv_authorization',
                expiresAt: 1_000,
                action: 'create',
              },
            });
            return (
              mode === 'copied'
                ? execution.pipe(
                    Effect.catch(() =>
                      Effect.fail(
                        makeZerospinError('aggregate-admission-backlog-full'),
                      ),
                    ),
                  )
                : execution
            ).pipe(Effect.asVoid);
          },
        },
      );
      const release = makeAggregateRelease(original.definition, {
        version: 1,
        models: original.models,
        api: original.api,
        actors: { viewer },
        system: original.system,
        contracts: { completeCount: original.contracts.completeCount },
        external: original.external,
      });
      const localSystem = makeSystem({
        name: system.name,
        aggregates: { account: { releases: { 1: release } } },
        services: { reservations: system.services.reservations },
      });
      const lock = makeAggregateSessionLock({
        aggregateName: 'account',
        aggregateVersion: 1,
        actorName: 'viewer',
        actorVersion: 1,
        sessionName: 'reader',
        claimsSchema: viewer.claimsSchema,
        models: viewer.exposedModels,
        modelNames: Object.keys(viewer.exposedModels),
        contracts: viewer.contracts,
      });
      const failure = await runInDurableObject(repo, async ({ db, key }) => {
        const backpressure = makeZerospinError({
          code: 'aggregate-admission-backlog-full',
          extra: { retryable: true },
        });
        const exit = await config.managedRuntime.runPromise(
          authorizeAggregateSession({
            ...key,
            db,
            sessionName: 'reader',
            claims: { aggregateId: key.aggregateId, userId: 'one' },
            aggregateSessionLock: lock,
            executeSystemAggregateCommand: ({ command }) => {
              expect(command).not.toHaveProperty('id');
              return Effect.fail(backpressure);
            },
          }).pipe(Effect.provideService(System, localSystem), Effect.exit),
        );
        if (exit._tag !== 'Failure') {
          expect.fail('Expected authorization rejection');
        }
        const reason = exit.cause.reasons[0];
        if (reason === undefined || !Cause.isFailReason(reason)) {
          expect.fail('Expected one typed authorization failure');
        }
        const error = reason.error;
        return {
          code:
            typeof error === 'object' && error !== null && 'code' in error
              ? error.code
              : null,
          sameFailure: error === backpressure,
        };
      });
      expect(failure).toEqual({
        code:
          mode === 'framework'
            ? 'aggregate-admission-backlog-full'
            : 'aggregate-authorization-failed',
        sameFailure: mode === 'framework',
      });
    }
  },
);
