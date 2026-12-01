import { AggregateSocketServerMessageSchema } from '@zerospin/core/aggregateSession/AggregateSocketProtocolSchema';
import { makeAggregateSessionLock } from '@zerospin/core/aggregateSession/make/makeAggregateSessionLock';
import { makeNodeCommandId } from '@zerospin/core/contracts/commandIds';
import { encodePayload } from '@zerospin/core/contracts/encodePayload';
import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';
import { expect, it } from 'vitest';

import { AggregateApi } from '../../src/AggregateApi/AggregateApi.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { teamV1 } from './system.ts';

it('admits a verified member command over its session WebSocket and projects the signed-in author', async () => {
  const api = getNativeSystemApi(getInstanceSystemId());
  const membership = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV1, {
      aggregateId: 'actor-team',
      contractName: 'addTeamMember',
      payload: { userId: 'user_alice' },
    }),
  );
  expect(membership.result._tag).toBe('Success');
  const cookie = env.TEST_CLERK_SESSIONS.alice;
  const token = /^__session[^=]*=([^;]+)/u.exec(cookie)?.[1];
  if (!token) throw new Error('Expected a Clerk session token');
  const owner = {
    aggregateName: 'team',
    aggregateVersion: 1,
    aggregateId: 'actor-team',
  };
  const member = teamV1.actors.member;
  const actor = { actorName: member.name, actorVersion: member.version };
  const sessionName = 'team';
  const lock = makeAggregateSessionLock({
    ...owner,
    ...actor,
    sessionName,
    claimsSchema: member.claimsSchema,
    models: member.exposedModels,
    modelNames: Object.keys(member.exposedModels),
    contracts: member.contracts,
  });
  const actorApi = new AggregateApi({
    systemName: 'team-chatroom',
    aggregateName: 'team',
    aggregateVersion: 1,
    ...actor,
  });
  const authenticated = await actorApi.authenticate({
    aggregateId: 'actor-team',
    credentials: { token },
  });
  let session = await authenticated.openSession({
    sessionName,
    aggregateSessionLock: lock,
  });
  const nodeId = 'node_signed_in_alice';
  let snapshot = await session.getSnapshot({
    args: [{ nodeId: null }],
    traceContext: null,
  });
  if (
    snapshot.result._tag === 'Failure' &&
    snapshot.result.failure.code === 'actor-initializing'
  ) {
    await expect
      .poll(
        async () => {
          session = await authenticated.openSession({
            sessionName,
            aggregateSessionLock: lock,
          });
          snapshot = await session.getSnapshot({
            args: [{ nodeId: null }],
            traceContext: null,
          });
          if (
            snapshot.result._tag === 'Failure' &&
            snapshot.result.failure.code !== 'actor-initializing'
          ) {
            throw new Error(snapshot.result.failure.message);
          }
          return snapshot.result._tag;
        },
        { timeout: 10000, interval: 50 },
      )
      .toBe('Success');
  }
  if (snapshot.result._tag !== 'Success') {
    expect.fail(JSON.stringify(snapshot.result));
  }
  const { aggregateIndex, claims, dispositionChainHash, resolvedThrough } =
    snapshot.result.success;
  expect(claims.userId).toBe('user_alice');
  const ticket = await session.createWebSocketTicket({
    args: [],
    traceContext: null,
  });
  if (ticket.result._tag !== 'Success') {
    expect.fail(JSON.stringify(ticket.result));
  }

  const response = await SELF.fetch(
    'https://api.team-chatroom.zerospin.localhost/ws-aggregate-session-commands?ticket=' +
      encodeURIComponent(ticket.result.success.ticket),
    { headers: { Upgrade: 'websocket' } },
  );
  const socket = response.webSocket;
  if (!socket) {
    expect.fail(
      'Expected an authenticated Team Actor WebSocket, HTTP ' + response.status,
    );
  }
  const frames: (typeof AggregateSocketServerMessageSchema.Type)[] = [];
  socket.addEventListener('message', event =>
    frames.push(
      Schema.decodeUnknownSync(
        Schema.fromJsonString(AggregateSocketServerMessageSchema),
      )(event.data),
    ),
  );
  socket.accept();
  try {
    await expect
      .poll(() => frames.some(frame => frame.type === 'ready'), {
        timeout: 10000,
      })
      .toBe(true);
    socket.send(
      JSON.stringify({
        type: 'resume',
        nodeId,
        aggregateIndex,
        dispositionChainHash,
        outcomeIndex: resolvedThrough,
      }),
    );
    await expect.poll(() => frames.at(-1)?.type).toBe('replay-complete');
    const id = makeNodeCommandId(nodeId, 1);
    socket.send(
      JSON.stringify({
        type: 'pushAggregateCommand',
        command: {
          ...owner,
          ...actor,
          claims,
          sessionName,
          id,
          nodeId,
          pushIndex: 1,
          kind: 'actor',
          commandName: 'sendMessage',
          contractVersion: 1,
          payload: Effect.runSync(
            encodePayload(teamV1.actors.member.contracts.sendMessage, {
              version: 1,
              payload: {
                messageId: 'msg_alice_actor',
                body: 'From Alice',
                attachments: [],
                senderUserId: null,
              },
            }),
          ),
        },
      }),
    );
    await expect
      .poll(() => {
        const admission = frames.find(
          frame =>
            frame.type === 'aggregateCommandAdmission' ||
            frame.type === 'aggregateCommandAdmissionFailed',
        );
        if (admission?.type === 'aggregateCommandAdmissionFailed') {
          throw new Error(
            admission.failure.code + ' ' + admission.failure.message,
          );
        }
        return admission;
      })
      .toMatchObject({ type: 'aggregateCommandAdmission', id, pushIndex: 1 });
    await expect
      .poll(async () => {
        const result = await session.getSnapshot({
          args: [{ nodeId: null }],
          traceContext: null,
        });
        if (result.result._tag !== 'Success') return undefined;
        return result.result.success.resources.find(
          row => row.id === 'msg_alice_actor',
        );
      })
      .toMatchObject({ id: 'msg_alice_actor', senderUserId: 'user_alice' });
  } finally {
    socket.close();
  }
});
