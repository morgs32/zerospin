import { mediaLibraryStorage } from '@zerospin/media-library/server';
import { prefixId } from '@zerospin/sdk/browser';
import * as serverSdk from '@zerospin/sdk/server';
import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { beforeAll, expect, it, vi } from 'vitest';

import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      PUBLIC_FILES: R2Bucket;
      TEST_CLERK_SESSIONS: { alice: string; bob: string; expired: string };
    }
  }
}

const teamV1 = system.aggregates.team.releases[1];
const assetId = 'sample.txt';

function teamFile(team: string, cookie?: string, requestedAsset = assetId) {
  return new Request(
    `https://team-chatroom.zerospin.localhost/api/teams/${team}/files/${requestedAsset}`,
    { headers: cookie ? { Cookie: cookie } : {} },
  );
}

beforeAll(async () => {
  const api = getNativeSystemApi(getInstanceSystemId());
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
  const file = new File(['A file for Red.'], assetId, { type: 'text/plain' });
  const attachments = system.services.attachments.releases[1];
  const storedId = await Effect.runPromise(
    attachments
      .store({ file, assetId })
      .pipe(Effect.provide(mediaLibraryStorage(env))),
  );
  expect(storedId).toBe(assetId);
});

async function expectDenied(request: Request, status: 401 | 404) {
  const response = await SELF.fetch(request);
  expect(response.status).toBe(status);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
}

it('denies signed-out, invalid, and expired sessions before opening the Media Library', async () => {
  for (const session of [
    undefined,
    '__session=invalid; __client_uat=1',
    env.TEST_CLERK_SESSIONS.expired,
  ]) {
    await expectDenied(teamFile('red', session), 401);
  }
});

it('streams a sent message’s attachment only to current members of the addressed Team', async () => {
  const { alice, bob } = env.TEST_CLERK_SESSIONS;
  const api = getNativeSystemApi(getInstanceSystemId());
  for (const [aggregateId, userId] of [
    ['red', 'user_alice'],
    ['red', 'user_alice'],
    ['blue', 'user_bob'],
  ] as const) {
    const membership = await Effect.runPromise(
      api.executeSystemAggregateCommand(teamV1, {
        aggregateId,
        contractName: 'addTeamMember',
        payload: { userId },
      }),
    );
    expect(membership.result._tag).toBe('Success');
  }
  await expectDenied(teamFile('red', alice), 404);

  for (const [senderUserId, body, result] of [
    ['user_bob', 'Team files', 'Failure'],
    ['user_alice', 'Team files', 'Success'],
    ['user_alice', 'Team files', 'Success'],
    ['user_alice', 'Different message', 'Failure'],
  ] as const) {
    const outcome = await Effect.runPromise(
      api.executeSystemAggregateCommand(teamV1, {
        aggregateId: 'red',
        contractName: 'sendMessage',
        payload: {
          messageId: prefixId(teamV1.models.message, 'first-message'),
          senderUserId,
          body,
          attachments: [{ assetId }, { assetId: 'sample.png' }],
        },
      }),
    );
    expect(outcome.result._tag).toBe(result);
  }
  const response = await SELF.fetch(teamFile('red', alice));
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('text/plain');
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.text()).toBe('A file for Red.');
  await expectDenied(teamFile('red', alice, 'unattached.txt'), 404);

  for (const team of ['red', 'blue']) {
    await expectDenied(teamFile(team, bob), 404);
  }

  const removal = await Effect.runPromise(
    api.executeSystemAggregateCommand(teamV1, {
      aggregateId: 'red',
      contractName: 'removeTeamMember',
      payload: { userId: 'user_alice' },
    }),
  );
  expect(removal.result._tag).toBe('Success');
  await expectDenied(teamFile('red', alice), 404);
});

it('forwards multipart bytes to an authored POST while the Team member route stays closed', async () => {
  const url =
    'https://team-chatroom.zerospin.localhost/api/teams/red/files/sample.txt';
  const response = await SELF.fetch(url, { method: 'POST' });
  expect([404, 405]).toContain(response.status);
  const body = new FormData();
  body.append(
    'file',
    new File(['Uploaded through the System API.'], 'note.txt', {
      type: 'text/plain',
    }),
  );
  const uploaded = await SELF.fetch(
    'https://team-chatroom.zerospin.localhost/api/upload',
    { method: 'POST', body },
  );
  expect(uploaded.status).toBe(201);
  const { assetId } = await uploaded.json<{ assetId: string }>();
  expect(await (await env.PUBLIC_FILES.get(assetId))?.text()).toBe(
    'Uploaded through the System API.',
  );
});

it('preserves the session socket handshake and retires the old attachment URL', async () => {
  const origin = 'https://team-chatroom.zerospin.localhost';
  expect(
    (await SELF.fetch(origin + '/ws-aggregate-session-commands')).status,
  ).toBe(426);
  expect((await SELF.fetch(origin + '/api/teams/red/files/')).status).toBe(404);
  const retired = await SELF.fetch(
    origin + '/zerospin/actor/team/1/red/teamMember/1/files/sample.txt',
  );
  expect(await retired.text()).not.toBe('A file for Red.');
});

it('returns 500 if the addressed AggregateVersionRepo is unavailable', async () => {
  const unavailable = vi
    .spyOn(serverSdk, 'getAggregateApi')
    .mockRejectedValue(new Error('Repo unavailable'));
  try {
    const response = await system.api!.fetch(
      teamFile('red', env.TEST_CLERK_SESSIONS.alice),
    );
    expect(response.status).toBe(500);
  } finally {
    unavailable.mockRestore();
  }
});
