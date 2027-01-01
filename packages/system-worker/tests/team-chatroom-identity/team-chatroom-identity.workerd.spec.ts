import type { AggregateResourceRequestSchema } from '@zerospin/core/aggregateSession/AggregateResourceChangesSchema';
import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { validateAggregateSessionPayload } from '@zerospin/core/aggregateSession/prepareAggregateSessionCommand';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { System } from '@zerospin/core/system/System';
import { sha256 } from '@zerospin/core/utils/sha256';
import { makeZerospinError } from '@zerospin/error';
import {
  authorizeAggregateSession,
  decodeAggregateSession,
} from '@zerospin/owner-release-worker/AggregateVersionRepo/authorizeAggregateSession/authorizeAggregateSession';
import { makeActorApi, makeSystemApi } from '@zerospin/sdk/server';
import { runInDurableObject, SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { assert, beforeAll, expect, it, onTestFinished, vi } from 'vitest';

import { getAggregateActorChain } from '../../src/AggregateActorChain/getAggregateActorChain.ts';
import { getAggregateActorCommandArchive } from '../../src/AggregateActorCommandArchive/getAggregateActorCommandArchive.ts';
import { aggregateActorVersionRepoNameUtils } from '../../src/AggregateActorVersionRepo/aggregateActorVersionRepoName.ts';
import { AggregateApi } from '../../src/AggregateApi/AggregateApi.ts';
import { authenticateAggregateClaims } from '../../src/AggregateApi/authenticate/authenticateAggregate/utils/authenticateAggregateClaims.ts';
import { AggregateChain } from '../../src/AggregateChain/AggregateChain.ts';
import type { AggregateSessionApi } from '../../src/AggregateSessionApi/AggregateSessionApi.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getAggregateVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { makeWorkerRpcEnvelope } from '../../src/runWorkerInvocation/runWorkerInvocation.ts';
import { SystemApi } from '../../src/SystemApi/SystemApi.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { postV1 } from './contracts/postV1.ts';
import { sendMessageV2 } from './contracts/sendMessageV2.ts';
import { chatIdentity } from './identities.ts';
import { memberTeamSession } from './memberTeamSession.ts';
import { messageV1 } from './models/messageV1.ts';
import { moderatorTeamSession } from './moderatorTeamSession.ts';
import { stagedPayloads } from './stagedPayloads.ts';
import config, { system } from './system.ts';
import { teamV2 } from './teamV2.ts';
import { userV1 } from './userV1.ts';

const systemId = getInstanceSystemId();
const api = getNativeSystemApi(systemId);
const aggregateId = 'red';
const assetId = 'note.txt';
const key = { systemId, aggregateName: teamV2.name, aggregateId };
const moderatorRequest = {
  sessionName: moderatorTeamSession.sessionName,
  aggregateSessionLock: makeAggregateSessionLock(moderatorTeamSession),
};
const decodeFrame = Schema.decodeUnknownSync(
  Schema.fromJsonString(AggregateSocketServerMessageSchema),
);

beforeAll(async () => {
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
});

function teamHistory(aggregateId: string) {
  return Effect.runPromise(
    getAggregateVersionChain({
      key: {
        systemId,
        aggregateName: teamV2.name,
        aggregateVersion: teamV2.version,
        aggregateId,
      },
    }),
  );
}

function readAdmissionProgress({ db, schema }: AggregateChain) {
  return {
    admittedThroughIndex: db.select().from(schema.commandProgress).get()
      ?.admittedThroughIndex,
    producers: db.select().from(schema.nodeProducers).all(),
  };
}

async function readTeamSnapshot(
  session: Pick<AggregateSessionApi, 'getSnapshot'>,
  nodeId: string,
) {
  return vi.waitUntil(async () => {
    const { result } = await session.getSnapshot({
      args: [{ nodeId }],
      traceContext: null,
    });
    if (result._tag === 'Success') return result.success;
    if (result.failure.code !== 'actor-initializing') {
      expect.fail(result.failure.message);
    }
  }, 10000);
}

async function openTeamSocket(ticket: string) {
  const response = await SELF.fetch(
    'https://api.team-chatroom.zerospin.localhost/ws-aggregate-session-commands?ticket=' +
      encodeURIComponent(ticket),
    { headers: { Upgrade: 'websocket' } },
  );
  const socket = response.webSocket;
  if (!socket) expect.fail('WebSocket upgrade failed: ' + response.status);
  const frames: (typeof AggregateSocketServerMessageSchema.Type)[] = [];
  let closed: { code: number; reason: string } | undefined;
  socket.addEventListener('message', event => {
    frames.push(decodeFrame(event.data));
  });
  socket.addEventListener('close', event => {
    closed = { code: event.code, reason: event.reason };
  });
  socket.accept();
  try {
    await vi.waitUntil(
      () => frames.some(frame => frame.type === 'ready'),
      10000,
    );
  } catch (error) {
    socket.close();
    throw error;
  }
  return {
    socket,
    frames,
    closed: () => closed,
    [Symbol.dispose]: () => socket.close(),
  };
}

async function readSocketResources(
  { socket, frames }: Awaited<ReturnType<typeof openTeamSocket>>,
  request: typeof AggregateResourceRequestSchema.Type,
) {
  const start = frames.length;
  socket.send(JSON.stringify({ type: 'readResourceChanges', request }));
  const { page } = await vi.waitUntil(
    () => frames.slice(start).find(frame => frame.type === 'resourcePage'),
    10000,
  );
  assert(page.checkpoint && page.view, 'Expected a single fixture page');
  return { rows: page.rows, checkpoint: page.checkpoint, view: page.view };
}

async function followSocket(
  connection: Awaited<ReturnType<typeof openTeamSocket>>,
  page: Awaited<ReturnType<typeof readSocketResources>>,
  outcomeIndex: number,
) {
  connection.socket.send(
    JSON.stringify({
      type: 'follow',
      checkpoint: page.checkpoint,
      view: page.view,
      outcomeIndex,
    }),
  );
  await vi.waitUntil(
    () => connection.frames.some(frame => frame.type === 'following'),
    10000,
  );
}

const directIdentity = { userId: 'user_bob', organizationId: 'org_acme' };
const directFacts = {
  identity: directIdentity,
  claims: { role: 'moderator' },
  expiresAt: Date.UTC(2100, 0, 1),
};
const directInput = {
  messageId: 'msg_direct',
  body: 'Direct',
  attachments: [],
} as const;
const encodedInput = { ...directInput, attachments: '[]' };

const memberFacts = { identity: { userId: 'user_alice' }, claims: {} };
const memberMessage = {
  aggregateName: 'team',
  aggregateVersion: 2,
  actorName: 'member',
  actorVersion: 2,
  commandName: 'sendMessage',
  contractVersion: 2,
} as const;
const invalidGrant = 'command-admission-grant-invalid';
const grantCases = [
  ['Team grant on Room', { aggregateName: 'room', payload: '{' }, invalidGrant],
  ['unknown Actor', { actorName: 'unknown', payload: '{' }, invalidGrant],
  ['stale Actor', { actorVersion: 1, payload: '{' }, invalidGrant],
  [
    'Admin borrowing Member’s sendMessage',
    { actorName: 'admin', payload: '{' },
    invalidGrant,
  ],
  ['unknown command', { commandName: 'unknown', payload: '{' }, invalidGrant],
  ['stale contract', { contractVersion: 1, payload: '{' }, invalidGrant],
  [
    'incomplete payload for a granted command',
    { payload: '{}' },
    'aggregate-chain-command-invalid',
  ],
] as const;

it.each(grantCases)(
  'Aggregate release checks the grant before decoding with %s',
  async (_, change, code) => {
    const command = {
      ...memberMessage,
      aggregateId: 'native-invalid',
      origin: 'direct',
      claims: memberFacts,
      ...change,
    } as const;
    const release = env[getOwnerReleaseBindingName(command)]!;
    const { result } = await release.validateAggregateAdmission(
      systemId,
      command,
    );
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
  },
);

it.each(grantCases)(
  'refuses a fresh Session push with %s without advancing the producer',
  async (_, change, code) => {
    const aggregateId = 'session-invalid';
    const actor =
      'actorName' in change && change.actorName === 'admin'
        ? teamV2.actors.admin
        : teamV2.actors.member;
    const claims = await config.managedRuntime.runPromise(
      authenticateAggregateClaims({
        actor,
        request: { aggregateId, credentials: { token: 'alice-member' } },
      }),
    );
    const command = {
      ...memberMessage,
      aggregateId,
      claims,
      sessionName: actor.name + 'Team',
      nodeId: 'node_writer',
      sessionId: 'sesn_writer',
      sessionIndex: 1,
      pushIndex: 1,
      ...change,
    } as const;
    const chain = Effect.runSync(
      AggregateChain.getRepo({
        key: { systemId, aggregateName: command.aggregateName, aggregateId },
      }),
    );
    expect((await chain.awaitStartup()).result._tag).toBe('Success');
    const before = await runInDurableObject(chain, readAdmissionProgress);
    const { result } = await chain.admitFromAggregateNode({
      commands: [command],
    });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(await runInDurableObject(chain, readAdmissionProgress)).toEqual(
      before,
    );
  },
);

it.each([
  ...grantCases,
  ['missing release', { aggregateVersion: 1 }, 'system-spec-not-accepted'],
  ['Admin with valid input', { actorName: 'admin' }, invalidGrant],
  [
    'present sender',
    {
      payload: JSON.stringify({
        ...encodedInput,
        senderUserId: memberFacts.identity.userId,
      }),
    },
    'actor-protected-payload-field',
  ],
  [
    'extra identity field',
    {
      actorName: 'moderator',
      actorVersion: 1,
      claims: {
        ...directFacts,
        identity: { ...directIdentity, unexpected: true },
      },
    },
    'command-claims-unsupported',
  ],
  [
    'extra policy claim',
    {
      actorName: 'moderator',
      actorVersion: 1,
      claims: { ...directFacts, claims: { role: 'moderator', admin: true } },
    },
    'command-claims-unsupported',
  ],
  [
    'nonempty member claims',
    {
      claims: { ...memberFacts, claims: { admin: true } },
    },
    'command-claims-unsupported',
  ],
  [
    'credential assertion',
    { claims: { ...memberFacts, credentials: {} } },
    'system-api-arguments-invalid',
  ],
] as const)(
  'refuses a direct RPC with %s before admission',
  async (_, change, code) => {
    const aggregateId = 'direct-invalid';
    const command = {
      ...memberMessage,
      aggregateId,
      origin: 'direct',
      claims: memberFacts,
      payload: JSON.stringify(encodedInput),
      ...change,
    } as const;
    const chain = Effect.runSync(
      AggregateChain.getRepo({
        key: { systemId, aggregateName: command.aggregateName, aggregateId },
      }),
    );
    expect((await chain.awaitStartup()).result._tag).toBe('Success');
    const before = await runInDurableObject(chain, readAdmissionProgress);
    const { result } = await new SystemApi(
      systemId,
    ).executeSystemAggregateCommand({
      args: [{ command }],
      traceContext: null,
    });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect(await runInDurableObject(chain, readAdmissionProgress)).toEqual(
      before,
    );
    expect(
      (await chain.getAggregateCommand({ aggregateIndex: 1 })).result,
    ).toEqual({ _tag: 'Success', success: null });
  },
);

it('binds trusted moderator sends without a welcome and retains direct and Session outcomes after compaction', async () => {
  using fetch = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const aggregateId = 'direct';
  const trusted = makeSystemApi({
    url: 'https://api.team-chatroom.zerospin.localhost',
    secretKey: 'sk_dev',
  });
  const team = trusted.getAggregateApi(teamV2, aggregateId);
  const moderator = team.actors.moderator(directFacts);
  const send = moderator.sendMessage(directInput);
  expect(fetch).not.toHaveBeenCalled();
  const joined = await Effect.runPromise(
    team.addTeamMember({ userId: directIdentity.userId }),
  );
  expect(joined._tag).toBe('Success');
  const outcome = await Effect.runPromise(send);
  expect(outcome._tag).toBe('Success');
  const conflict = { ...directInput, body: 'Conflicting text' };
  const refused = await Effect.runPromise(moderator.sendMessage(conflict));
  expect(refused).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'message-id-conflict' },
  });
  const source = Effect.runSync(
    AggregateChain.getRepo({ key: { ...key, aggregateId } }),
  );
  const privateHistory = Effect.runSync(
    getAggregateActorChain({
      key: {
        ...key,
        aggregateId,
        actorName: 'moderator',
        identity: directIdentity,
      },
    }),
  );
  // Neither a projection nor a Session is needed to receive direct originals.
  await expect
    .poll(async () => (await privateHistory.readPage({ limit: 10 })).result)
    .toMatchObject({
      _tag: 'Success',
      success: {
        commands: [
          {
            aggregateIndex: 3,
            outcome: { ...refused, phase: 'execution' },
          },
          {
            aggregateIndex: 2,
            outcome: { ...outcome, phase: 'execution' },
          },
        ],
      },
    });

  const binding = {
    aggregateVersion: 2,
    actorName: 'moderator',
    actorVersion: 1,
    sessionName: moderatorTeamSession.sessionName,
    nodeId: 'node_writer',
    claims: await config.managedRuntime.runPromise(
      authenticateAggregateClaims({
        actor: teamV2.actors.moderator,
        request: { aggregateId, credentials: { assertion: 'bob-moderator' } },
      }),
    ),
  };
  expect(
    (await source.registerNode({ ...binding, create: true })).result._tag,
  ).toBe('Success');
  const payload = { ...encodedInput, senderUserId: directIdentity.userId };
  const commands = [directInput, conflict].map(({ body }, index) => ({
    ...binding,
    aggregateName: key.aggregateName,
    aggregateId,
    commandName: 'sendMessage',
    contractVersion: 2,
    sessionId: 'sesn_writer' as const,
    sessionIndex: index + 1,
    pushIndex: index + 1,
    payload: JSON.stringify({ ...payload, body }),
  }));
  const admitted = await source.admitFromAggregateNode({ commands });
  expect(admitted.result).toMatchObject({
    _tag: 'Success',
    success: [{ _tag: 'Admitted' }, { _tag: 'Admitted' }],
  });
  expect((await source.executeCommandsThrough(5)).result._tag).toBe('Success');
  await expect
    .poll(() => source.getRepoTableRows({ tableName: 'commandProgress' }))
    .toMatchObject({
      result: {
        _tag: 'Success',
        success: { rows: [{ compactedThroughIndex: 5 }] },
      },
    });
  const history = await teamHistory(aggregateId);
  const published = await history.getEvaluatedCommandPage({ afterIndex: 1 });
  if (published.result._tag === 'Failure') {
    expect.fail(published.result.failure.message);
  }
  const originals = published.result.success.rows;
  expect(originals[0]).toMatchObject({
    aggregateIndex: 2,
    actorName: 'moderator',
    origin: 'direct',
    claims: directFacts,
    outcome,
    operations: [{ modelName: 'message', resourceId: directInput.messageId }],
  });
  assert(originals[0] && originals[0].origin === 'direct');
  expect(JSON.parse(originals[0]!.payload!)).toMatchObject({
    senderUserId: 'user_bob',
  });
  expect(originals.map(row => row.outcome._tag)).toEqual([
    'Success',
    'Failure',
    'Success',
    'Failure',
  ]);
  await expect
    .poll(async () => (await privateHistory.readPage({ limit: 10 })).result)
    .toEqual({
      _tag: 'Success',
      success: {
        hasOlder: false,
        commands: originals
          .map(({ id, aggregateIndex, outcome }, index) => ({
            id,
            aggregateIndex,
            actorCommandIndex: index + 1,
            aggregateVersion: 2,
            actorName: 'moderator',
            actorVersion: 1,
            commandName: 'sendMessage',
            contractVersion: 2,
            sessionId: index < 2 ? null : 'sesn_writer',
            sessionIndex: index < 2 ? null : index - 1,
            payload: {
              ...payload,
              body: index % 2 === 0 ? directInput.body : conflict.body,
            },
            outcome: {
              phase: 'execution',
              ...outcome,
            },
          }))
          .reverse(),
      },
    });
});

/*
 * 1. Refuse the welcome before admission.
 * 2. Hold one retry while a second open provisions the Team.
 * 3. Compare both snapshots with the two System command outcomes.
 */
it('refuses an open under backpressure and creates one welcome across concurrent retries', async () => {
  const aggregateId = 'opening';
  const member = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'addTeamMember',
      payload: { userId: 'user_bob' },
    }),
  );
  expect(member._tag).toBe('Success');
  const moderator = new AggregateApi(moderatorTeamSession);
  const access = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'bob-moderator' },
  });

  // 1 — Backpressure prevents the open from issuing a ticket.
  const execute = AggregateChain.prototype.admitInitializationCommand;
  using admission = vi.spyOn(
    AggregateChain.prototype,
    'admitInitializationCommand',
  );
  admission.mockResolvedValueOnce(
    await Effect.runPromise(
      makeWorkerRpcEnvelope(
        Effect.fail(
          makeZerospinError({
            code: 'aggregate-admission-backlog-full',
            extra: { retryable: true },
          }),
        ),
      ),
    ),
  );
  const refused = await access.openSession(moderatorRequest);
  const ticket = await refused.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  expect(ticket.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-admission-backlog-full' },
  });
  const chain = Effect.runSync(
    AggregateChain.getRepo({
      key: { ...key, aggregateId },
    }),
  );
  // Only addTeamMember was admitted. There is no pending or committed welcome.
  expect(
    await runInDurableObject(
      chain,
      ({ db, schema }) =>
        db.select().from(schema.commandProgress).get()?.admittedThroughIndex,
    ),
  ).toBe(1);

  // 2 — Let the second open finish while the first welcome waits for admission.
  const welcomeAdmissionStarted = Promise.withResolvers<void>();
  const releaseWelcomeAdmission = Promise.withResolvers<void>();
  admission.mockImplementationOnce(
    async function (this: AggregateChain, props) {
      welcomeAdmissionStarted.resolve();
      await releaseWelcomeAdmission.promise;
      return execute.call(this, props);
    },
  );
  const first = access.openSession(moderatorRequest);
  await runInDurableObject(chain, () => welcomeAdmissionStarted.promise);
  const overlapping = await access
    .openSession(moderatorRequest)
    .finally(() => releaseWelcomeAdmission.resolve());

  // 3 — Both commands succeed, but only one creates the welcome.
  const snapshots = await Promise.all([
    readTeamSnapshot(await first, 'node_first'),
    readTeamSnapshot(overlapping, 'node_second'),
  ]);
  for (const snapshot of snapshots) {
    expect(
      snapshot.resources.filter(row => row.id === 'msg_welcome'),
    ).toMatchObject([{ senderUserId: 'user_bob', body: 'Welcome!' }]);
  }
  const history = await teamHistory(aggregateId);
  const { result } = await history.getEvaluatedCommandPage({ afterIndex: 1 });
  if (result._tag === 'Failure') expect.fail(result.failure.message);
  const welcome = {
    origin: 'initialization',
    actorName: 'moderator',
    actorVersion: 1,
    commandName: 'sendMessage',
    outcome: { _tag: 'Success' },
  };
  expect(result.success.rows).toMatchObject([welcome, welcome]);
  expect(result.success.rows.flatMap(row => row.operations)).toMatchObject([
    {
      operationName: 'create',
      modelName: 'message',
      resourceId: 'msg_welcome',
    },
  ]);
}, 30000);

it('refuses to open when the welcome conflicts with an existing message', async () => {
  const aggregateId = 'opening-conflict';
  const member = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'addTeamMember',
      payload: { userId: 'user_bob' },
    }),
  );
  expect(member._tag).toBe('Success');
  const existing = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'sendMessage',
      payload: {
        messageId: 'msg_welcome',
        senderUserId: 'user_bob',
        body: 'Reserved',
        attachments: [],
      },
    }),
  );
  expect(existing._tag).toBe('Success');
  const moderator = new AggregateApi(moderatorTeamSession);
  const access = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'bob-moderator' },
  });
  const refused = await access.openSession(moderatorRequest);
  const { result } = await refused.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'aggregate-authorization-failed' },
  });
  const history = await teamHistory(aggregateId);
  // The refusal can return while the evaluated command is still in the outbox.
  const command = await vi.waitUntil(async () => {
    const { result } = await history.getEvaluatedCommand({ aggregateIndex: 3 });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    return result.success;
  }, 5000);
  expect(command).toMatchObject({
    commandName: 'sendMessage',
    origin: 'initialization',
    actorName: 'moderator',
    actorVersion: 1,
    operations: [],
    outcome: {
      _tag: 'Failure',
      failure: { code: 'message-id-conflict' },
    },
  });
}, 10000);

/*
 * 1. Give Alice and Bob different originals with the same filename.
 * 2. Prove each Session's first valid position survives forgery and reply loss.
 * 3. Run trusted, credential-only and system sends on the same Team.
 * 4. Compare retained commands, selected rows, copied bytes and private progress.
 */
it('binds Session and direct Team senders and copies only from the verified owner', async () => {
  // 1 — A successful copy alone cannot prove the correct source.
  for (const userId of ['user_alice', 'user_bob']) {
    const member = await Effect.runPromise(
      api.executeSystemAggregateCommand(teamV2, {
        aggregateId,
        contractName: 'addTeamMember',
        payload: { userId },
      }),
    );
    expect(member._tag).toBe('Success');
    const asset = await Effect.runPromise(
      api.executeSystemAggregateCommand(userV1, {
        aggregateId: userId,
        contractName: 'registerAsset',
        payload: { assetId },
      }),
    );
    expect(asset._tag).toBe('Success');
    await env.PUBLIC_FILES.put(`originals/${userId}/${assetId}`, userId);
  }

  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  // 2 — Both Sessions have distinct private producers.
  const readers = [];
  for (const { definition, credentials, identity, messageId } of [
    {
      definition: memberTeamSession,
      credentials: { token: 'alice-member' },
      identity: { userId: 'user_alice' },
      messageId: 'msg_alice',
    },
    {
      definition: moderatorTeamSession,
      credentials: { assertion: 'bob-moderator' },
      identity: { userId: 'user_bob', organizationId: 'org_acme' },
      messageId: 'msg_bob',
    },
  ] as const) {
    const {
      systemName,
      aggregateName,
      aggregateVersion,
      actorName,
      actorVersion,
      sessionName,
    } = definition;
    const owner = { aggregateName, aggregateVersion, actorName, actorVersion };
    const actor = new AggregateApi({ systemName, ...owner });
    const access = await actor.authenticate({ aggregateId, credentials });
    const lock = makeAggregateSessionLock(definition);
    const nodeId = 'node_' + actorName;
    const snapshotRequest: { args: [{ nodeId: string }]; traceContext: null } =
      { args: [{ nodeId }], traceContext: null };
    const session = await access.openSession({
      sessionName,
      aggregateSessionLock: lock,
    });
    const history = Effect.runSync(
      getAggregateActorChain({
        key: { systemId, aggregateName, aggregateId, actorName, identity },
      }),
    );
    readers.push({ session, nodeId, messageId, history });
    const snapshot = await readTeamSnapshot(session, nodeId);
    const { aggregateIndex, dispositionChainHash, resolvedThrough, claims } =
      snapshot;
    expect(claims).not.toHaveProperty('claims');
    expect(claims).not.toHaveProperty('access');
    expect(claims.identity).toEqual(identity);
    expect(claims.identityBindings).toEqual({
      sendMessage: {
        contractVersion: 2,
        identityBindings: { senderUserId: 'userId' },
      },
    });
    const { result } = await session.createWebSocketTicket({
      args: [],
      traceContext: null,
    });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    expect(result.success.claims).toEqual(claims);
    const connection = await openTeamSocket(result.success.ticket);
    const { socket, frames } = connection;
    try {
      socket.send(
        JSON.stringify({
          type: 'resume',
          nodeId,
          aggregateIndex,
          dispositionChainHash,
          outcomeIndex: resolvedThrough,
        }),
      );
      const writerPage = await readSocketResources(connection, {
        afterIndex: null,
      });
      await followSocket(connection, writerPage, resolvedThrough);

      const payload = await Effect.runPromise(
        validateAggregateSessionPayload({
          contract: sendMessageV2,
          encodedClaims: claims,
          payload: { messageId, body: 'Hello Red', attachments: [{ assetId }] },
        }),
      );
      expect(payload.senderUserId).toBe(identity.userId);
      expect(
        Effect.runSync(encodePayload(sendMessageV2, { version: 2, payload })),
      ).toBe(stagedPayloads[identity.userId]);
      const command = {
        ...owner,
        aggregateId,
        claims,
        sessionName,
        nodeId,
        sessionId: 'sesn_writer',
        sessionIndex: 1,
        pushIndex: 1,
        commandName: 'sendMessage',
        contractVersion: 2,
        payload: stagedPayloads[identity.userId],
      };
      const type = 'pushAggregateCommand';
      const original = JSON.parse(command.payload);
      const { senderUserId, ...missing } = original;
      const other = senderUserId === 'user_alice' ? 'user_bob' : 'user_alice';
      const forged = await chain.admitDirectCommand({
        command: {
          ...owner,
          aggregateId,
          origin: 'direct',
          commandName: 'sendMessage',
          contractVersion: 2,
          claims: {
            identity,
            claims: actorName === 'member' ? {} : { role: 'moderator' },
          },
          payload: JSON.stringify({ ...original, senderUserId: other }),
        },
      });
      expect(forged.result).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'command-payload-identity-mismatch' },
      });

      for (const [change, code] of [
        [
          { contractVersion: 1 },
          'aggregate-session-command-contract-unavailable',
        ],
        [
          { commandName: 'removeTeamMember' },
          'aggregate-session-command-contract-unavailable',
        ],
        [
          { payload: JSON.stringify(missing) },
          'aggregate-chain-command-invalid',
        ],
        [
          { payload: JSON.stringify({ ...original, senderUserId: other }) },
          'aggregate-session-command-identity-mismatch',
        ],
      ] as const) {
        const start = frames.length;
        socket.send(
          JSON.stringify({ type, command: { ...command, ...change } }),
        );
        await expect
          .poll(() =>
            frames
              .slice(start)
              .find(frame => frame.type === 'aggregateCommandAdmissionFailed'),
          )
          .toMatchObject({
            pushIndex: 1,
            failure: { code },
          });
      }
      const position = { aggregateIndex: aggregateIndex + 1 };
      expect((await chain.getAggregateCommand(position)).result).toEqual({
        _tag: 'Success',
        success: null,
      });
      // A second device on this identity selects messages without attachments.
      const limited = await access.openSession({
        sessionName,
        aggregateSessionLock: {
          ...lock,
          models: { message: lock.models.message! },
          contracts: {},
          identityBindings: {},
        },
      });
      const readerNode = nodeId + '_reader';
      const readerSnapshot = await readTeamSnapshot(limited, readerNode);
      const readerTicket = await limited.createWebSocketTicket({
        args: [],
        traceContext: null,
      });
      if (readerTicket.result._tag === 'Failure') {
        expect.fail(readerTicket.result.failure.message);
      }
      using reader = await openTeamSocket(readerTicket.result.success.ticket);
      reader.socket.send(
        JSON.stringify({
          type: 'resume',
          nodeId: readerNode,
          aggregateIndex: readerSnapshot.aggregateIndex,
          dispositionChainHash: readerSnapshot.dispositionChainHash,
          outcomeIndex: readerSnapshot.resolvedThrough,
        }),
      );
      const readerPage = await readSocketResources(reader, {
        afterIndex: null,
      });
      expect(readerPage.checkpoint).toEqual(writerPage.checkpoint);
      await followSocket(reader, readerPage, readerSnapshot.resolvedThrough);

      // A valid first push still owns position one. Repeat it as if its reply had been lost.
      const push = JSON.stringify({ type, command });
      socket.send(push);
      const admitted = await vi.waitUntil(
        () => frames.find(frame => frame.type === 'aggregateCommandAdmission'),
        10000,
      );
      expect(admitted.admission).toMatchObject({
        _tag: 'Admitted',
        id: expect.stringMatching(/^cmd_team_/),
      });
      if (admitted.admission._tag !== 'Admitted') {
        expect.fail('First push was already covered');
      }
      const start = frames.length;
      socket.send(push);
      await expect
        .poll(() =>
          frames
            .slice(start)
            .find(frame => frame.type === 'aggregateCommandAdmission'),
        )
        .toEqual(admitted);
      socket.send(
        JSON.stringify({
          type,
          command: {
            ...command,
            payload: JSON.stringify({ ...original, body: 'Changed' }),
          },
        }),
      );
      await expect
        .poll(() =>
          frames
            .slice(start)
            .find(frame => frame.type === 'aggregateCommandAdmissionFailed'),
        )
        .toMatchObject({
          pushIndex: 1,
          failure: { code: 'node-admission-conflict' },
        });
      expect((await chain.getAggregateCommand(position)).result).toMatchObject({
        _tag: 'Success',
        success: { ...command, id: admitted.admission.id },
      });
      await expect
        .poll(
          async () => {
            const { result } = await session.getSnapshot(snapshotRequest);
            if (result._tag === 'Success') return result.success;
          },
          { timeout: 10000 },
        )
        .toMatchObject({
          resolvedThrough: 1,
          resources: expect.arrayContaining([
            expect.objectContaining({
              id: `mat_${messageId}-0`,
              status: 'ready',
            }),
          ]),
        });
      const selected = (messages: typeof frames) =>
        messages.find(
          frame =>
            frame.type === 'livePatch' &&
            frame.delta.upserted.some(row => row.id === messageId),
        );
      await expect
        .poll(() => selected(frames))
        .toMatchObject({
          from: writerPage.checkpoint,
          resolutions: [
            {
              id: admitted.admission.id,
              nodeId,
              pushIndex: 1,
              identity,
              outcome: { _tag: 'Success', finalizedAt: expect.any(Date) },
            },
          ],
          delta: {
            upserted: expect.arrayContaining([
              expect.objectContaining({ modelName: 'messageAttachment' }),
            ]),
          },
        });
      await expect
        .poll(() => selected(reader.frames))
        .toMatchObject({
          from: readerPage.checkpoint,
          delta: { upserted: [{ modelName: 'message', id: messageId }] },
          resolutions: [],
        });

      const patch = selected(frames);
      assert(patch?.type === 'livePatch');
      const through = patch.through.aggregateIndex;
      const readResolutions = JSON.stringify({
        type: 'readPushResolutions',
        afterPushIndex: 0,
        through,
      });
      socket.send(readResolutions);
      reader.socket.send(readResolutions);
      await expect
        .poll(() => frames.find(frame => frame.type === 'pushResolutions'))
        .toEqual({
          type: 'pushResolutions',
          resolutions: patch.resolutions,
          through,
          hasMore: false,
        });
      await expect
        .poll(() =>
          reader.frames.find(frame => frame.type === 'pushResolutions'),
        )
        .toEqual({
          type: 'pushResolutions',
          resolutions: [],
          through,
          hasMore: false,
        });
    } finally {
      socket.close();
    }
  }

  // 3 — The same named contract completes the sender at each public SDK boundary.
  using _http = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation((input, init) => SELF.fetch(input, init));
  const url = 'https://api.team-chatroom.zerospin.localhost';
  const trusted = makeSystemApi({ url, secretKey: 'sk_dev' }).getAggregateApi(
    teamV2,
    aggregateId,
  );
  const verified = makeActorApi({ url }).getAggregateApi(teamV2, aggregateId);
  const content = { body: 'Hello Red', attachments: [{ assetId }] };
  const trustedOutcome = await Effect.runPromise(
    trusted.actors
      .member({ identity: { userId: 'user_alice' }, claims: {} })
      .sendMessage({ ...content, messageId: 'msg_trusted' }),
  );
  const credentialedOutcome = await Effect.runPromise(
    verified.actors
      .moderator({ credentials: { assertion: 'bob-moderator' } })
      .sendMessage({ ...content, messageId: 'msg_credential' }),
  );
  const systemOutcome = await Effect.runPromise(
    trusted.sendMessage({
      ...content,
      messageId: 'msg_system',
      senderUserId: 'user_alice',
    }),
  );
  for (const outcome of [trustedOutcome, credentialedOutcome, systemOutcome]) {
    expect(outcome._tag).toBe('Success');
  }

  // 4 — Neither a peer's position nor a direct send resolves a Session command.
  const history = await teamHistory(aggregateId);
  const rows = await vi.waitUntil(async () => {
    const { result } = await history.getEvaluatedCommandPage({ afterIndex: 0 });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    const rows = result.success.rows;
    if (
      rows.filter(row => row.commandName === 'finishAttachment').length >= 5
    ) {
      return rows;
    }
  }, 5000);
  const sends = rows
    .filter(row => row.origin !== 'subscription')
    .filter(row => row.commandName === 'sendMessage');
  expect(sends).toHaveLength(5);
  expect(
    rows.filter(row => row.commandName === 'finishAttachment'),
  ).toHaveLength(5);
  const snapshots = await Promise.all(
    readers.map(({ session, nodeId }) => readTeamSnapshot(session, nodeId)),
  );
  for (const snapshot of snapshots) expect(snapshot.resolvedThrough).toBe(1);
  // Private history includes both kinds of authenticated original. A System
  // send with the same senderUserId and the attachment continuations stay out.
  for (const { history, messageId } of readers) {
    await expect
      .poll(async () => (await history.readPage({ limit: 50 })).result)
      .toMatchObject({
        _tag: 'Success',
        success: {
          hasOlder: false,
          commands: [
            {
              actorCommandIndex: 2,
              sessionId: null,
              sessionIndex: null,
              payload: {
                messageId:
                  messageId === 'msg_alice' ? 'msg_trusted' : 'msg_credential',
              },
              outcome: { phase: 'execution', _tag: 'Success' },
            },
            {
              actorCommandIndex: 1,
              sessionId: 'sesn_writer',
              sessionIndex: 1,
              payload: { messageId },
              outcome: { phase: 'execution', _tag: 'Success' },
            },
          ],
        },
      });
  }
  for (const [messageId, senderUserId, actorName, actorVersion, origin] of [
    ['msg_alice', 'user_alice', 'member', 2, 'session'],
    ['msg_bob', 'user_bob', 'moderator', 1, 'session'],
    ['msg_trusted', 'user_alice', 'member', 2, 'direct'],
    ['msg_credential', 'user_bob', 'moderator', 1, 'direct'],
    ['msg_system', 'user_alice', undefined, undefined, 'direct'],
  ] as const) {
    const attachmentId = `mat_${messageId}-0`;
    const expected = JSON.parse(stagedPayloads[senderUserId]);
    const send = sends.find(
      row => JSON.parse(row.payload!).messageId === messageId,
    );
    if (!send) expect.fail(`Missing evaluation for ${messageId}`);
    const provenance =
      actorName === undefined
        ? { origin }
        : {
            actorName,
            actorVersion,
            origin,
            claims: { identity: { userId: senderUserId } },
          };
    expect(send).toMatchObject({
      ...provenance,
      contractVersion: 2,
      outcome: { _tag: 'Success' },
      operations: [
        { resourceId: messageId },
        { resourceId: attachmentId },
        { operationName: 'external' },
      ],
    });
    const { result: admission } = await chain.getAggregateCommand({
      aggregateIndex: send.aggregateIndex,
    });
    if (admission._tag === 'Failure') expect.fail(admission.failure.message);
    expect(admission.success).toMatchObject({
      ...provenance,
      id: send.id,
      payload: send.payload,
    });
    expect(JSON.parse(send.payload!)).toEqual({ ...expected, messageId });
    if (origin !== 'session') expect(send).not.toHaveProperty('nodeId');
    if (actorName === undefined) {
      for (const command of [send, admission.success]) {
        expect(command).not.toHaveProperty('actorName');
        expect(command).not.toHaveProperty('actorVersion');
        expect(command).not.toHaveProperty('claims');
      }
    }
    expect(JSON.stringify(send)).not.toContain('bob-moderator');
    for (const snapshot of snapshots) {
      expect(snapshot.resources).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: messageId,
            senderUserId,
            body: 'Hello Red',
          }),
          expect.objectContaining({
            id: attachmentId,
            messageId,
            status: 'ready',
            originalAssetId: assetId,
          }),
        ]),
      );
    }
    const file = await env.PUBLIC_FILES.get(
      `teams/${aggregateId}/${attachmentId}`,
    );
    expect(file?.customMetadata?.source).toBe(
      `originals/${senderUserId}/${assetId}`,
    );
    expect(await file?.text()).toBe(senderUserId);
  }
}, 30000);

/*
 * 1. Open once and observe the welcome command.
 * 2. Expire the live socket at the first push, before admission.
 * 3. Reject expired, unauthorized and mismatched renewal requests.
 * 4. Renew as moderator and retry the original bytes at pushIndex 1.
 */
it('renews moderator access without provisioning again or moving the expired push', async () => {
  const {
    systemName,
    aggregateName,
    aggregateVersion,
    actorName,
    actorVersion,
    sessionName,
  } = moderatorTeamSession;
  const owner = { aggregateName, aggregateVersion, actorName, actorVersion };
  const moderator = new AggregateApi({ systemName, ...owner });
  const aggregateId = 'renewal';
  const nodeId = 'node_renewal';
  const key = { systemId, aggregateName, aggregateId };
  const chain = Effect.runSync(AggregateChain.getRepo({ key }));
  const history = await teamHistory(aggregateId);
  const progress = () => runInDurableObject(chain, readAdmissionProgress);
  const sends = async () => {
    const { result } = await history.getEvaluatedCommandPage({ afterIndex: 0 });
    if (result._tag === 'Failure') expect.fail(result.failure.message);
    return result.success.rows.filter(row => row.commandName === 'sendMessage');
  };

  // 1 — The initializer sends the welcome. The snapshot registers Bob's producer.
  const member = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'addTeamMember',
      payload: { userId: 'user_bob' },
    }),
  );
  expect(member._tag).toBe('Success');
  const access = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'bob-moderator' },
  });
  const session = await access.openSession(moderatorRequest);
  const { result: initial } = await session.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  if (initial._tag === 'Failure') expect.fail(initial.failure.message);
  const { openProof } = initial.success;
  if (!openProof) expect.fail('An identity Session must prove its open');
  const renewal = {
    ...moderatorRequest,
    expectedClaims: initial.success.claims,
    openProof,
  };
  // The browser requests its baseline in a separate batch with the same credential.
  const baseline = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'bob-moderator' },
  });
  const snapshot = await readTeamSnapshot(
    await baseline.renewSession(renewal),
    nodeId,
  );
  expect(snapshot.claims).toEqual(initial.success.claims);
  const { claims, aggregateIndex, dispositionChainHash, resolvedThrough } =
    snapshot;
  expect(claims.identity).toEqual({
    userId: 'user_bob',
    organizationId: 'org_acme',
  });
  const { expiresAt } = claims;
  if (typeof expiresAt !== 'number') {
    expect.fail('Expected an expiring moderator');
  }
  expect(
    snapshot.resources.filter(row => row.id === 'msg_welcome'),
  ).toMatchObject([{ senderUserId: 'user_bob', body: 'Welcome!' }]);
  const resume = JSON.stringify({
    type: 'resume',
    nodeId,
    aggregateIndex,
    dispositionChainHash,
    outcomeIndex: resolvedThrough,
  });
  using first = await openTeamSocket(initial.success.ticket);
  first.socket.send(resume);
  const firstPage = await readSocketResources(first, { afterIndex: null });
  await followSocket(first, firstPage, resolvedThrough);
  const opened = await progress();
  expect(opened).toMatchObject({
    admittedThroughIndex: aggregateIndex,
    producers: [{ nodeId, lastPushIndex: 0, lastCommandId: null }],
  });
  const welcome = await sends();
  expect(welcome).toMatchObject([
    {
      origin: 'initialization',
      actorName,
      actorVersion,
      aggregateIndex,
      outcome: { _tag: 'Success' },
    },
  ]);

  // 2 — Prepare the push before moving both isolation boundaries to the deadline.
  const payload = await Effect.runPromise(
    validateAggregateSessionPayload({
      contract: sendMessageV2,
      encodedClaims: claims,
      payload: { messageId: 'msg_renew', body: 'Renew!', attachments: [] },
    }),
  );
  const command = {
    ...owner,
    aggregateId,
    sessionName,
    nodeId,
    sessionId: 'sesn_writer',
    sessionIndex: 1,
    pushIndex: 1,
    claims,
    commandName: 'sendMessage',
    contractVersion: 2,
    payload: Effect.runSync(
      encodePayload(sendMessageV2, { version: 2, payload }),
    ),
  };
  const push = JSON.stringify({ type: 'pushAggregateCommand', command });
  using _clock = vi
    .spyOn(Effect.runSync(Clock.Clock), 'currentTimeMillisUnsafe')
    .mockReturnValue(expiresAt);
  onTestFinished(() => env.TEAM_CLOCK.setTime(null));
  await env.TEAM_CLOCK.setTime(expiresAt);
  first.socket.send(push);
  await expect
    .poll(first.closed)
    .toEqual({ code: 4001, reason: 'session-access-expired' });
  expect(await progress()).toEqual(opened);

  // 3 — A fresh deadline cannot restore a missing role or change the opened Session.
  const reader = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'bob-reader' },
  });
  const moved = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'bob-moved' },
  });
  const untimed = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'bob-no-expiry' },
  });
  const invalid = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'invalid' },
  });
  const fresh = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'bob-renewed' },
  });
  for (const [reason, actor, change, code] of [
    ['invalid credentials', invalid, {}, 'aggregate-authentication-failed'],
    ['expired access', access, {}, 'session-access-expired'],
    ['omitted deadline', untimed, {}, 'session-access-expired'],
    [
      'different session',
      fresh,
      { sessionName: 'other' },
      'actor-capability-mismatch',
    ],
    ...[{ actorName: 'member' }, { actorVersion: 2 }].map(
      origin =>
        [
          'different Actor selection',
          fresh,
          {
            aggregateSessionLock: {
              ...moderatorRequest.aggregateSessionLock,
              origin: {
                ...moderatorRequest.aggregateSessionLock.origin,
                ...origin,
              },
            },
          },
          'actor-capability-mismatch',
        ] as const,
    ),
    [
      'changed grant',
      fresh,
      { expectedClaims: { ...claims, identityBindings: {} } },
      'session-claims-mismatch',
    ],
    ['lost role', reader, {}, 'session-access-revoked'],
    ['changed verified organization', moved, {}, 'session-claims-mismatch'],
    [
      'different organization',
      fresh,
      {
        expectedClaims: {
          ...claims,
          identity: { userId: 'user_bob', organizationId: 'org_other' },
        },
      },
      'session-claims-mismatch',
    ],
    [
      'changed lock',
      fresh,
      {
        aggregateSessionLock: {
          ...moderatorRequest.aggregateSessionLock,
          models: {},
        },
      },
      'session-claims-mismatch',
    ],
    [
      'removed the signed deadline',
      fresh,
      {
        openProof: { ...openProof, expiresAt: null },
      },
      'session-claims-mismatch',
    ],
  ] as const) {
    const refused = await actor.renewSession({ ...renewal, ...change });
    const { result } = await refused.createWebSocketTicket({
      args: [],
      traceContext: null,
    });
    expect(result, reason).toMatchObject({
      _tag: 'Failure',
      failure: { code },
    });
    expect(await progress(), reason).toEqual(opened);
  }

  // 4 — Check provisioning at ticket issuance, before the retry can add a command.
  const renewed = await fresh.renewSession(renewal);
  const { result } = await renewed.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  if (result._tag === 'Failure') expect.fail(result.failure.message);
  expect(result.success.claims.identity).toEqual(claims.identity);
  expect(result.success.claims.expiresAt).toBeGreaterThan(expiresAt);
  const afterRenewal = await sends();
  using second = await openTeamSocket(result.success.ticket);
  second.socket.send(resume);
  const secondPage = await readSocketResources(second, { afterIndex: null });
  await followSocket(second, secondPage, resolvedThrough);
  expect(await progress()).toEqual(opened);
  second.socket.send(push);
  const reply = await vi.waitUntil(
    () =>
      second.frames.find(frame => frame.type === 'aggregateCommandAdmission'),
    10000,
  );
  expect(reply.pushIndex).toBe(1);
  if (reply.admission._tag !== 'Admitted') {
    expect.fail('The expired push was already covered');
  }
  const { id } = reply.admission;
  expect((await progress()).producers).toMatchObject([
    { nodeId, lastPushIndex: 1, lastCommandId: id },
  ]);
  await expect.poll(sends, { timeout: 10000 }).toMatchObject([
    ...afterRenewal,
    {
      ...command,
      id,
      claims: { ...result.success.claims, claims: { role: 'moderator' } },
      outcome: { _tag: 'Success' },
    },
  ]);
  // Duplicate welcomes leave one row, so count the initializer commands themselves.
  const provisioning = afterRenewal.filter(
    row => row.origin === 'initialization',
  );
  expect(
    provisioning,
    'Initializer commands after ticket renewal',
  ).toHaveLength(1);
  expect(afterRenewal).toEqual(welcome);
}, 30000);

/*
 * 1. Resume the reader from a verified snapshot.
 * 2. Expire both isolates and publish without another reader request.
 * 3. Reject the repeated assertion, then read changes from the same checkpoint.
 */
it('withholds live messages from an expired idle reader until it renews and resumes', async () => {
  const moderator = new AggregateApi(moderatorTeamSession);
  const aggregateId = 'idle-reader';
  const nodeId = 'node_reader';
  const member = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'addTeamMember',
      payload: { userId: 'user_bob' },
    }),
  );
  expect(member._tag).toBe('Success');
  const credentials = { assertion: 'bob-moderator' };
  const access = await moderator.authenticate({ aggregateId, credentials });
  const session = await access.openSession(moderatorRequest);
  const { result: initial } = await session.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  if (initial._tag === 'Failure') expect.fail(initial.failure.message);
  const { claims, openProof, ticket } = initial.success;
  const { expiresAt } = claims;
  if (!openProof || typeof expiresAt !== 'number') {
    expect.fail('Expected a timed open');
  }
  const { aggregateIndex, dispositionChainHash, resolvedThrough } =
    await readTeamSnapshot(session, nodeId);
  const resume = JSON.stringify({
    type: 'resume',
    nodeId,
    aggregateIndex,
    dispositionChainHash,
    outcomeIndex: resolvedThrough,
  });

  // 1 — Wait for follow so any later frame is live delivery.
  using idle = await openTeamSocket(ticket);
  idle.socket.send(resume);
  const idlePage = await readSocketResources(idle, { afterIndex: null });
  await followSocket(idle, idlePage, resolvedThrough);
  const before = idle.frames.slice();

  // 2 — The next publication must challenge the idle reader before releasing data.
  using _clock = vi
    .spyOn(Effect.runSync(Clock.Clock), 'currentTimeMillisUnsafe')
    .mockReturnValue(expiresAt);
  onTestFinished(() => env.TEAM_CLOCK.setTime(null));
  await env.TEAM_CLOCK.setTime(expiresAt);
  expect(idle.closed()).toBeUndefined();
  const sent = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'sendMessage',
      payload: {
        messageId: 'msg_waiting',
        senderUserId: 'user_bob',
        body: 'After expiry',
        attachments: [],
      },
    }),
  );
  expect(sent._tag).toBe('Success');
  await vi.waitUntil(
    () => idle.closed() || idle.frames.length > before.length,
    10000,
  );
  expect(idle.frames).toEqual(before);
  expect(idle.closed()).toEqual({
    code: 4001,
    reason: 'session-access-expired',
  });

  // 3 — Only a later verified deadline can release the missed message.
  const renewal = { ...moderatorRequest, expectedClaims: claims, openProof };
  const repeated = await moderator.authenticate({ aggregateId, credentials });
  const expired = await repeated.renewSession(renewal);
  const refused = await expired.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  expect(refused.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-access-expired' },
  });
  const fresh = await moderator.authenticate({
    aggregateId,
    credentials: { assertion: 'bob-renewed' },
  });
  const renewed = await fresh.renewSession(renewal);
  const { result } = await renewed.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  if (result._tag === 'Failure') expect.fail(result.failure.message);
  expect(result.success.claims.expiresAt).toBeGreaterThan(expiresAt);
  using resumed = await openTeamSocket(result.success.ticket);
  resumed.socket.send(resume);
  const recovered = await readSocketResources(resumed, {
    afterIndex: idlePage.checkpoint.aggregateIndex,
    dispositionChainHash: idlePage.checkpoint.dispositionChainHash,
    view: idlePage.view,
  });
  expect(recovered).toMatchObject({
    checkpoint: { aggregateIndex: aggregateIndex + 1 },
    rows: [{ resourceId: 'msg_waiting', deleted: false }],
  });
  expect(JSON.parse(recovered.rows[0]!.resource!)).toMatchObject({
    id: 'msg_waiting',
    body: 'After expiry',
  });
  await followSocket(resumed, recovered, resolvedThrough);
}, 30000);

it('reads a Team snapshot without starting an Actor and withholds it after membership removal', async () => {
  const aggregateId = 'stateless-team';
  const userId = 'user_alice';
  const added = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'addTeamMember',
      payload: { userId },
    }),
  );
  expect(added._tag).toBe('Success');
  const sent = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'sendMessage',
      payload: {
        messageId: 'msg_stateless',
        senderUserId: userId,
        body: 'Stateless snapshot',
        attachments: [],
      },
    }),
  );
  expect(sent._tag).toBe('Success');

  const repoName = Effect.runSync(
    aggregateActorVersionRepoNameUtils.makeName({
      ...key,
      aggregateId,
      aggregateVersion: teamV2.version,
      actorName: memberTeamSession.actorName,
      actorVersion: memberTeamSession.actorVersion,
      identity: { userId },
    }),
  );
  const access = await new AggregateApi(memberTeamSession).authenticate({
    aggregateId,
    credentials: { token: 'alice-member' },
  });
  const session = await access.openSession({
    sessionName: memberTeamSession.sessionName,
    aggregateSessionLock: makeAggregateSessionLock(memberTeamSession),
  });
  const args: Parameters<typeof session.getSnapshot>[0] = {
    args: [{ nodeId: null }],
    traceContext: null,
  };
  expect((await session.getSnapshot(args)).result).toMatchObject({
    _tag: 'Success',
    success: {
      aggregateIndex: 2,
      resolvedThrough: 0,
      resources: expect.arrayContaining([
        expect.objectContaining({
          id: 'msg_stateless',
          body: 'Stateless snapshot',
        }),
      ]),
    },
  });
  const removed = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'removeTeamMember',
      payload: { userId },
    }),
  );
  expect(removed._tag).toBe('Success');
  expect((await session.getSnapshot(args)).result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-access-revoked' },
  });
  const repos = await Effect.runPromise(
    api.getRepoRegistrations({ repoType: 'AggregateActorVersionRepo' }),
  );
  expect(repos.map(repo => repo.repoName)).not.toContain(repoName);
});

it('requires the verified moderator role even for a Team member', async () => {
  const moderator = new AggregateApi(moderatorTeamSession);
  const member = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId: 'private',
      contractName: 'addTeamMember',
      payload: { userId: 'user_bob' },
    }),
  );
  expect(member._tag).toBe('Success');
  const access = await moderator.authenticate({
    aggregateId: 'private',
    credentials: { assertion: 'bob-reader' },
  });
  const session = await access.openSession(moderatorRequest);
  const { result } = await session.getSnapshot({
    args: [{ nodeId: null }],
    traceContext: null,
  });
  expect(result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'session-access-revoked' },
  });
});

it('permits a System sender and keeps membership and duplicate checks', async () => {
  const aggregateId = 'seed';
  const senderUserId = 'user_alice';
  const membership = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'addTeamMember',
      payload: { userId: senderUserId },
    }),
  );
  expect(membership._tag).toBe('Success');
  const payload = {
    messageId: 'msg_welcome',
    senderUserId,
    body: 'Welcome!',
    attachments: [],
  } as const;
  for (const [input, expected] of [
    [payload, { _tag: 'Success' }],
    [payload, { _tag: 'Success' }],
    [
      { ...payload, senderUserId: 'user_missing' },
      { _tag: 'Failure', failure: { code: 'sender-not-team-member' } },
    ],
    [
      { ...payload, body: 'Changed' },
      { _tag: 'Failure', failure: { code: 'message-id-conflict' } },
    ],
  ] as const) {
    const outcome = await Effect.runPromise(
      api.executeSystemAggregateCommand(teamV2, {
        aggregateId,
        contractName: 'sendMessage',
        payload: input,
      }),
    );
    expect(outcome).toMatchObject(expected);
  }
});

it('withholds the welcome and ticket when a fresh open fails or expires during authorization', async () => {
  const {
    systemName,
    aggregateName,
    aggregateVersion,
    actorName,
    actorVersion,
  } = moderatorTeamSession;
  const moderator = new AggregateApi({
    systemName,
    aggregateName,
    aggregateVersion,
    actorName,
    actorVersion,
  });
  const aggregateId = 'failed-open';
  const chain = Effect.runSync(
    AggregateChain.getRepo({ key: { systemId, aggregateName, aggregateId } }),
  );
  const member = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV2, {
      aggregateId,
      contractName: 'addTeamMember',
      payload: { userId: 'user_bob' },
    }),
  );
  expect(member._tag).toBe('Success');
  const wrongLock = {
    ...moderatorRequest,
    aggregateSessionLock: {
      ...moderatorRequest.aggregateSessionLock,
      sessionName: 'other',
    },
  };
  for (const [assertion, request, code] of [
    ['invalid', moderatorRequest, 'aggregate-authentication-failed'],
    ['bob-moderator', wrongLock, 'aggregate-session-lock-unsupported'],
    ['bob-reader', moderatorRequest, 'session-access-revoked'],
  ] as const) {
    const access = await moderator.authenticate({
      aggregateId,
      credentials: { assertion },
    });
    const session = await access.openSession(request);
    const { result } = await session.createWebSocketTicket({
      args: [],
      traceContext: null,
    });
    expect(result).toMatchObject({ _tag: 'Failure', failure: { code } });
    if (code === 'session-access-revoked' && result._tag === 'Failure') {
      expect(result.failure.extra).toEqual({
        identity: { userId: 'user_bob', organizationId: 'org_acme' },
      });
    }
  }
  // Invoke the release handler here so the policy and both deadline
  // checks share one clock. Cross the deadline only inside the policy.
  await runInDurableObject(chain, async ({ db }) => {
    const actor = teamV2.actors.moderator;
    const claims = await config.managedRuntime.runPromise(
      authenticateAggregateClaims({
        actor,
        request: { aggregateId, credentials: { assertion: 'bob-moderator' } },
      }),
    );
    const deadline = Date.UTC(2100, 0, 1);
    using clock = vi
      .spyOn(Effect.runSync(Clock.Clock), 'currentTimeMillisUnsafe')
      .mockReturnValue(deadline - 1);
    using policy = vi.spyOn(actor, 'authorize').mockImplementationOnce(() =>
      Effect.sync(() => {
        clock.mockReturnValue(deadline);
        return undefined;
      }),
    );
    using initialize = vi.spyOn(actor.session.initialize!, 'payload');
    const failure = await config.managedRuntime.runPromise(
      decodeAggregateSession({
        aggregateName,
        aggregateVersion,
        aggregateId,
        request: { ...moderatorRequest, claims },
      }).pipe(
        Effect.flatMap(session =>
          authorizeAggregateSession({
            session,
            db,
            systemId,
          }),
        ),
        Effect.provideService(System, system),
        Effect.flip,
      ),
    );
    expect(policy).toHaveBeenCalledOnce();
    expect(failure).toMatchObject({ code: 'session-access-expired' });
    expect(initialize).not.toHaveBeenCalled();
  });
  expect(
    await runInDurableObject(
      chain,
      ({ db, schema }) =>
        db.select().from(schema.commandProgress).get()?.admittedThroughIndex,
    ),
  ).toBe(1);
});

it('assigns dense private positions once and pages over a relocated prefix', async () => {
  const sourceKey = {
    ...key,
    actorName: 'member',
    identity: { userId: 'user_archive', dimensions: { z: 1, a: 'red/blue' } },
  };
  const history = Effect.runSync(getAggregateActorChain({ key: sourceKey }));
  const command = {
    id: 'cmd_team_001' as const,
    commandName: 'sendMessage',
    contractVersion: 2,
    aggregateIndex: 1,
    aggregateVersion: 1,
    actorName: 'member',
    actorVersion: 1,
    sessionId: null,
    sessionIndex: null,
    payload: { messageId: 'msg_archive' },
    outcome: {
      phase: 'execution' as const,
      _tag: 'Success' as const,
      success: null,
      finalizedAt: new Date(1000),
    },
  };
  const wrong = await history.appendOriginalCommand({
    sourceKey: { ...sourceKey, identity: { userId: 'user_other' } },
    command,
  });
  expect(wrong.result).toMatchObject({
    _tag: 'Failure',
    failure: { code: 'actor-command-source-mismatch' },
  });
  for (let index = 1; index <= 357; index++) {
    const input = {
      sourceKey,
      command: {
        ...command,
        id: `cmd_team_${String(index).padStart(3, '0')}` as const,
        aggregateIndex: index * 3 - 2,
        aggregateVersion: index < 5 ? 1 : 2,
      },
    };
    expect((await history.appendOriginalCommand(input)).result._tag).toBe(
      'Success',
    );
    if (index === 2 || index === 357) {
      // Lost acknowledgement, then a contradictory retry of the same position.
      expect((await history.appendOriginalCommand(input)).result._tag).toBe(
        'Success',
      );
      expect(
        (
          await history.appendOriginalCommand({
            sourceKey,
            command: { ...input.command, payload: null },
          })
        ).result,
      ).toMatchObject({
        _tag: 'Failure',
        failure: { code: 'actor-command-conflict' },
      });
    }
  }
  const reopened = Effect.runSync(
    getAggregateActorChain({
      key: {
        ...sourceKey,
        identity: {
          dimensions: { a: 'red/blue', z: 1 },
          userId: 'user_archive',
        },
      },
    }),
  );
  const latest = await reopened.readPage({ limit: 99 });
  if (latest.result._tag === 'Failure') {
    expect.fail(latest.result.failure.message);
  }
  expect(latest.result.success.commands).toHaveLength(99);
  expect(latest.result.success.commands.at(0)).toMatchObject({
    actorCommandIndex: 357,
    aggregateIndex: 1069,
  });
  expect(latest.result.success.hasOlder).toBe(true);
  const next = {
    ...command,
    id: 'cmd_team_358' as const,
    aggregateIndex: 1072,
  };
  expect(
    (await history.appendOriginalCommand({ sourceKey, command: next })).result
      ._tag,
  ).toBe('Success');
  // A delayed duplicate can arrive after a later publication moved it to an Archive.
  expect(
    (await history.appendOriginalCommand({ sourceKey, command })).result._tag,
  ).toBe('Success');
  for (const changed of [{ payload: null }, { aggregateIndex: 1075 }]) {
    expect(
      (
        await history.appendOriginalCommand({
          sourceKey,
          command: { ...command, ...changed },
        })
      ).result,
    ).toMatchObject({
      _tag: 'Failure',
      failure: { code: 'actor-command-conflict' },
    });
  }
  // The previous cursor stays fixed as position 258 moves out of the head.
  // The next page spans both the 1–256 and 257–512 Archives.
  const older = await reopened.readPage({
    limit: 4,
    beforeActorCommandIndex:
      latest.result.success.commands.at(-1)!.actorCommandIndex,
  });
  expect(older.result).toMatchObject({
    _tag: 'Success',
    success: {
      hasOlder: true,
      commands: [258, 257, 256, 255].map(index => ({
        actorCommandIndex: index,
        aggregateIndex: index * 3 - 2,
        outcome: command.outcome,
      })),
    },
  });

  // Address the Archive directly so the Chain cannot reject the input first.
  const archive = Effect.runSync(
    getAggregateActorCommandArchive({
      key: { ...sourceKey, firstActorCommandIndex: 257 },
    }),
  );
  const page = await archive.readPage({ limit: 4 });
  if (page.result._tag === 'Failure') expect.fail(page.result.failure.message);
  expect(page.result.success.map(row => row.actorCommandIndex)).toEqual([
    258, 257,
  ]);
  const retry = { sourceKey, ...page.result.success[0]! };
  expect((await archive.append(retry)).result._tag).toBe('Success');
  for (const [actorCommandIndex, code] of [
    [256, 'actor-command-index-invalid'],
    [513, 'actor-command-index-invalid'],
    [260, 'actor-command-history-gap'],
    [258, 'actor-command-conflict'],
  ] as const) {
    const reply = await archive.append({
      ...retry,
      actorCommandIndex,
      command: { ...retry.command, payload: null },
    });
    expect(reply.result).toMatchObject({ _tag: 'Failure', failure: { code } });
    expect((await archive.readPage({ limit: 4 })).result).toEqual(page.result);
  }
}, 30000);

async function openRoomReader(
  aggregateId: string,
  aggregateVersion: number,
  nodeId: string,
  userId: string,
) {
  const owner = {
    aggregateName: 'room',
    aggregateVersion,
    actorName: 'writer',
    actorVersion: 1,
  };
  const actor = new AggregateApi({ systemName: system.name, ...owner });
  const access = await actor.authenticate({
    aggregateId,
    credentials: { userId },
  });
  const sessionName = 'writeRoom';
  const session = await access.openSession({
    sessionName,
    aggregateSessionLock: makeAggregateSessionLock({
      ...owner,
      sessionName,
      identity: chatIdentity,
      claimsSchema: Schema.Struct({}),
      modelNames: ['message'],
      models: { message: messageV1 },
      contracts: { post: postV1 },
    }),
  });
  const snapshot = await readTeamSnapshot(session, nodeId);
  const { result } = await session.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  if (result._tag === 'Failure') expect.fail(result.failure.message);
  const connection = await openTeamSocket(result.success.ticket);
  onTestFinished(() => connection.socket.close());
  const { aggregateIndex, dispositionChainHash, resolvedThrough, claims } =
    snapshot;
  connection.socket.send(
    JSON.stringify({
      type: 'resume',
      nodeId,
      aggregateIndex,
      dispositionChainHash,
      outcomeIndex: resolvedThrough,
    }),
  );
  const page = await readSocketResources(connection, { afterIndex: null });
  await followSocket(connection, page, resolvedThrough);
  return {
    socket: connection.socket,
    snapshot,
    session,
    producer: {
      ...owner,
      aggregateId,
      nodeId,
      claims,
      sessionName,
      sessionId: 'sesn_' + nodeId,
    },
    history: async () => {
      const history = Effect.runSync(
        getAggregateActorChain({
          key: {
            systemId,
            aggregateName: owner.aggregateName,
            aggregateId,
            actorName: owner.actorName,
            identity: claims.identity,
          },
        }),
      );
      const { result } = await history.readPage({ limit: 10 });
      if (result._tag === 'Failure') expect.fail(result.failure.message);
      expect(result.success.hasOlder).toBe(false);
      return result.success.commands.toReversed();
    },
    patches: () =>
      connection.frames.filter(frame => frame.type === 'livePatch'),
  };
}

it.each([false, true])(
  'keeps original room history across divergent releases (Bob interleaved: %s)',
  async interleaved => {
    const aggregateId = interleaved ? 'mixed' : 'solo';
    const aliceV1 = await openRoomReader(aggregateId, 1, 'node_a', 'alice');
    expect(aliceV1.snapshot.aggregateIndex).toBe(0);
    let aliceV2: typeof aliceV1 | undefined;
    let bob: typeof aliceV1 | undefined;
    const steps = [
      { node: 'a', pushIndex: 1, body: 'one' },
      { node: 'a', pushIndex: 2, body: '' },
      { node: 'a', pushIndex: 3, body: 'three' },
      ...(interleaved ? [{ node: 'bob', pushIndex: 1, body: 'four' }] : []),
      { node: 'b', pushIndex: 1, body: 'also long' },
      { node: 'a', pushIndex: 4, body: 'five' },
    ];
    for (const [index, { node, pushIndex, body }] of steps.entries()) {
      if (index === 3) {
        aliceV2 = await openRoomReader(aggregateId, 2, 'node_b', 'alice');
        expect(aliceV2.snapshot).toMatchObject({
          aggregateIndex: 3,
          resources: [{ id: 'msg_1' }, { id: 'msg_3' }],
        });
        await expect.poll(aliceV2.history).toEqual(await aliceV1.history());
        if (interleaved) {
          bob = await openRoomReader(aggregateId, 1, 'node_bob', 'bob');
        }
      }
      const writer = node === 'a' ? aliceV1 : node === 'b' ? aliceV2 : bob;
      if (!writer) expect.fail('Missing reader ' + node);
      const aggregateIndex = index + 1;
      writer.socket.send(
        JSON.stringify({
          type: 'pushAggregateCommand',
          command: {
            ...writer.producer,
            pushIndex,
            sessionIndex: pushIndex,
            commandName: 'post',
            contractVersion: 1,
            payload: JSON.stringify({
              messageId: 'msg_' + aggregateIndex,
              senderUserId: node === 'bob' ? 'bob' : 'alice',
              body,
            }),
          },
        }),
      );
      for (const reader of [aliceV1, aliceV2, bob]) {
        if (!reader) continue;
        await expect
          .poll(() => reader.patches().at(-1)?.through.aggregateIndex, {
            timeout: 10000,
          })
          .toBe(aggregateIndex);
      }
      await expect
        .poll(async () => (await writer.history()).at(-1)?.aggregateIndex)
        .toBe(aggregateIndex);
    }
    if (!aliceV2) expect.fail('Missing v2 reader');
    await expect.poll(aliceV2.history).toEqual(await aliceV1.history());
    const originals = await aliceV1.history();
    expect(
      originals.map(row => [
        row.actorCommandIndex,
        row.aggregateIndex,
        row.aggregateVersion,
        row.sessionId,
        row.sessionIndex,
        row.outcome._tag,
      ]),
    ).toEqual([
      [1, 1, 1, 'sesn_node_a', 1, 'Success'],
      [2, 2, 1, 'sesn_node_a', 2, 'Failure'],
      [3, 3, 1, 'sesn_node_a', 3, 'Success'],
      [4, interleaved ? 5 : 4, 2, 'sesn_node_b', 1, 'Success'],
      [5, interleaved ? 6 : 5, 1, 'sesn_node_a', 4, 'Success'],
    ]);
    expect(originals[1]?.outcome).toMatchObject({
      failure: { code: 'empty-message' },
    });
    const v1 = await Effect.runPromise(
      getAggregateVersionChain({
        key: {
          systemId,
          aggregateName: 'room',
          aggregateId,
          aggregateVersion: 1,
        },
      }),
    );
    const fourth = originals[3]!;
    expect(
      (await v1.getEvaluatedCommand({ aggregateIndex: fourth.aggregateIndex }))
        .result,
    ).toMatchObject({
      _tag: 'Success',
      success: {
        id: fourth.id,
        outcome: {
          _tag: 'Failure',
          failure: { code: 'message-too-long' },
        },
      },
    });
    const bobHistory = (await bob?.history()) ?? [];
    if (bob) {
      expect(bobHistory).toMatchObject([
        {
          actorCommandIndex: 1,
          aggregateIndex: 4,
          payload: { senderUserId: 'bob' },
          outcome: { _tag: 'Success' },
        },
      ]);
    }
    const commands = [...originals, ...bobHistory].sort(
      (x, y) => x.aggregateIndex - y.aggregateIndex,
    );
    expect(new Set(commands.map(row => row.id)).size).toBe(steps.length);
    expect(commands.map(row => row.payload)).toEqual(
      steps.map(({ node, body }, index) => ({
        messageId: 'msg_' + (index + 1),
        senderUserId: node === 'bob' ? 'bob' : 'alice',
        body,
      })),
    );

    for (const reader of [aliceV1, aliceV2, bob]) {
      if (!reader) continue;
      const { session, snapshot, producer } = reader;
      let hash = sha256('zerospin.aggregate.disposition.v1');
      const expected = [];
      for (const [index, { node, pushIndex }] of steps.entries()) {
        const { id, aggregateIndex, outcome } = commands[index]!;
        const failed = index === 1 || (reader !== aliceV2 && node === 'b');
        const from = { aggregateIndex: index, dispositionChainHash: hash };
        hash = sha256(
          JSON.stringify([
            hash,
            aggregateIndex,
            id,
            failed ? 'Failure' : 'Success',
          ]),
        );
        if (aggregateIndex === snapshot.aggregateIndex) {
          expect(snapshot.dispositionChainHash).toBe(hash);
        }
        if (aggregateIndex <= snapshot.aggregateIndex) continue;
        const own = producer.nodeId === 'node_' + node;
        expected.push({
          from,
          through: { aggregateIndex, dispositionChainHash: hash },
          delta: {
            upserted: failed ? [] : [{ id: 'msg_' + aggregateIndex }],
            deleted: [],
          },
          resolutions: own
            ? [
                {
                  id,
                  aggregateIndex,
                  dispositionChainHash: hash,
                  nodeId: producer.nodeId,
                  pushIndex,
                  outcome:
                    outcome._tag === 'Success'
                      ? {
                          _tag: 'Success',
                          success: outcome.success,
                          finalizedAt: outcome.finalizedAt,
                        }
                      : {
                          _tag: 'Failure',
                          failure: outcome.failure,
                          finalizedAt: outcome.finalizedAt,
                        },
                },
              ]
            : [],
        });
      }
      expect(reader.patches()).toMatchObject(expected);
      expect(await readTeamSnapshot(session, producer.nodeId)).toMatchObject({
        aggregateIndex: steps.length,
        dispositionChainHash: hash,
        resolvedThrough: reader === aliceV1 ? 4 : 1,
      });
    }
  },
  30_000,
);
