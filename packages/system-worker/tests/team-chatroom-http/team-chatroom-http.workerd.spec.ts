import { mediaLibraryStorage } from '@zerospin/media-library/server';
import { prefixId } from '@zerospin/sdk/browser';
import { createServerClient } from '@zerospin/sdk/server';
import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

// oxlint-disable-next-line eslint/no-restricted-imports -- Invoke Team Chatroom's app routes against its actual release Workers.
import {
  getTeamAttachment,
  uploadPersonalAsset,
} from '../../../../examples/team-chatroom/src/server/attachments.ts';
// oxlint-disable-next-line eslint/no-restricted-imports -- Simulate a late storage write for the same Team destination.
import { attachments } from '../../../../examples/team-chatroom/src/zerospin/modules/attachments.ts';
import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import './actorSend.ts';
import './seedCompletion.ts';
import './membershipDeparture.ts';
import { teamV1 } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      PUBLIC_FILES: R2Bucket;
      TEST_CLERK_SESSIONS: { alice: string; bob: string; expired: string };
    }
  }
}

const appOrigin = 'https://team-chatroom.zerospin.localhost';
const apiUrl = 'https://api.team-chatroom.zerospin.localhost';
function appEnvironment() {
  return {
    bindings: { ...env, ZEROSPIN_SYSTEM_URL: apiUrl },
    storage: mediaLibraryStorage(env),
  };
}

function download(teamId: string, assetId: string, cookie?: string) {
  const request = new Request(
    `${appOrigin}/api/teams/${teamId}/files/${assetId}`,
    {
      headers: cookie ? { Cookie: cookie } : {},
    },
  );
  return getTeamAttachment(request, { teamId, assetId }, appEnvironment());
}

beforeAll(async () => {
  const api = getNativeSystemApi(getInstanceSystemId());
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
});

beforeEach(() => {
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
    SELF.fetch(input, init),
  );
});
afterEach(() => vi.restoreAllMocks());

it('checks the Clerk session before attempting any release API read', async () => {
  for (const cookie of [
    undefined,
    '__session=invalid; __client_uat=1',
    env.TEST_CLERK_SESSIONS.expired,
  ]) {
    const response = await download('red', 'unknown', cookie);
    expect(response.status).toBe(401);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('uploads personal originals and serves only ready Team copies to current members', async () => {
  const api = getNativeSystemApi(getInstanceSystemId());
  const { alice, bob } = env.TEST_CLERK_SESSIONS;
  for (const [aggregateId, userId] of [
    ['red', 'user_alice'],
    ['blue', 'user_bob'],
  ] as const) {
    const outcome = await Effect.runPromise(
      api.executeSystemAggregateCommand(teamV1, {
        aggregateId,
        contractName: 'addTeamMember',
        payload: { userId },
      }),
    );
    expect(outcome.result._tag).toBe('Success');
  }
  for (const [assetId, cookie] of [
    ['alice.txt', alice],
    ['bob.txt', bob],
  ] as const) {
    const body = new FormData();
    body.append('file', new File([assetId], assetId, { type: 'text/plain' }));
    const request = new Request(appOrigin + '/api/me/files', {
      method: 'POST',
      headers: { Cookie: cookie, 'Idempotency-Key': assetId },
      body,
    });
    const upload = await uploadPersonalAsset(request, appEnvironment());
    expect(upload.status).toBe(201);
    expect(await upload.json()).toEqual({ assetId });
  }
  const messageId = prefixId(teamV1.models.message, 'mixed');
  const sent = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV1, {
      aggregateId: 'red',
      contractName: 'sendMessage',
      payload: {
        messageId,
        senderUserId: 'user_alice',
        body: 'Two attachments',
        attachments: [{ assetId: 'alice.txt' }, { assetId: 'bob.txt' }],
      },
    }),
  );
  expect(sent.result._tag).toBe('Success');
  const ready = prefixId(teamV1.models.messageAttachment, messageId + '-0');
  const failed = prefixId(teamV1.models.messageAttachment, messageId + '-1');
  const instance = createServerClient({ url: apiUrl, secretKey: 'sk_dev' });
  const team = await instance.getAggregateApi(teamV1, 'red');
  const rows = await team.welcomeAttachments({ messageId });
  expect(rows.result).toEqual({
    _tag: 'Success',
    success: [
      { assetId: 'alice.txt', status: 'ready' },
      { assetId: 'bob.txt', status: 'failed' },
    ],
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      yield* attachments.deleteOriginal({
        userId: 'user_alice',
        assetId: 'alice.txt',
      });
      const late = yield* attachments.copyToTeam(
        { userId: 'user_bob', assetId: 'bob.txt' },
        { teamId: 'red', attachmentId: failed },
        () => Promise.resolve(true),
      );
      expect(late).toBe('ready');
    }).pipe(Effect.provide(mediaLibraryStorage(env))),
  );
  const response = await download('red', ready, alice);
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('text/plain');
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.text()).toBe('alice.txt');
  expect((await download('red', failed, alice)).status).toBe(404);
  expect((await download('red', ready, bob)).status).toBe(404);
  expect((await download('blue', ready, bob)).status).toBe(404);
  const removed = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV1, {
      aggregateId: 'red',
      contractName: 'removeTeamMember',
      payload: { userId: 'user_alice' },
    }),
  );
  expect(removed.result._tag).toBe('Success');
  expect((await download('red', ready, alice)).status).toBe(404);
});

it('reports an unreachable Instance and preserves the session handshake', async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new Error('Instance unavailable'));
  expect(
    (await download('red', 'unavailable', env.TEST_CLERK_SESSIONS.alice))
      .status,
  ).toBe(500);
  expect(
    (await SELF.fetch(apiUrl + '/ws-aggregate-session-commands')).status,
  ).toBe(426);
  expect(
    (await SELF.fetch(apiUrl + '/api/teams/red/files/alice.txt')).status,
  ).not.toBe(200);
});
