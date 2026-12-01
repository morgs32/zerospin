import { mediaLibraryStorage } from '@zerospin/media-library/server';
import { prefixId } from '@zerospin/sdk/browser';
import { SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { beforeAll, expect, it, vi } from 'vitest';

import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';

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
    `https://team-chat.zerospin.localhost/zerospin/actor/team/1/${team}/teamMember/1/files/${requestedAsset}`,
    { headers: cookie ? { Cookie: cookie } : {} },
  );
}

beforeAll(async () => {
  const api = getNativeSystemApi('sys_teamchatfiles');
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

it('reuses a stable fixture ID and preserves its bytes after a conflict', async () => {
  const attachments = system.services.attachments.releases[1];
  const fixture = new File(['A file for Red.'], assetId, {
    type: 'text/plain',
  });
  await Effect.runPromise(
    Effect.gen(function* () {
      expect(yield* attachments.store({ file: fixture, assetId })).toBe(
        assetId,
      );
      const changed = new File(['A different file.'], assetId, {
        type: fixture.type,
      });
      const error = yield* Effect.flip(
        attachments.store({ file: changed, assetId }),
      );
      expect(error.message).toMatch(/conflict/i);
      const original = yield* attachments.file(assetId);
      expect(yield* Effect.promise(() => original.text())).toBe(
        'A file for Red.',
      );
    }).pipe(Effect.provide(mediaLibraryStorage(env))),
  );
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

it('rejects a nonmember before resolving the R2 bucket', async () => {
  const route = teamV1.actors.teamMember.http?.match(
    'GET',
    'https://team-chat.zerospin.localhost/files/sample.txt',
  );
  if (!route) throw new Error('Team file GET missing');
  const bucket = vi.fn();
  const response = await route.data({
    params: route.params,
    request: teamFile('red', env.TEST_CLERK_SESSIONS.bob),
    db: { models: teamV1.models, read: () => Effect.succeed(undefined) },
    env: {
      get PUBLIC_FILES() {
        return bucket();
      },
    },
  });
  expect(response.status).toBe(404);
  expect(bucket).not.toHaveBeenCalled();
});

it('streams a sent message’s attachment only to current members of the addressed Team', async () => {
  const { alice, bob } = env.TEST_CLERK_SESSIONS;
  const api = getNativeSystemApi('sys_teamchatfiles');
  for (const [aggregateId, userId] of [
    ['red', 'user_alice'],
    ['red', 'user_alice'],
    ['blue', 'user_bob'],
  ] as const) {
    const membership = await Effect.runPromise(
      api.executeAggregateCommand(teamV1, {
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
      api.executeAggregateCommand(teamV1, {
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
    api.executeAggregateCommand(teamV1, {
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
    'https://team-chat.zerospin.localhost/zerospin/actor/team/1/red/teamMember/1/files';
  const response = await SELF.fetch(url, { method: 'POST' });
  expect(response.status).toBe(404);
  const body = new FormData();
  body.append(
    'file',
    new File(['Uploaded at the Actor.'], 'note.txt', { type: 'text/plain' }),
  );
  const uploaded = await SELF.fetch(
    url.replace('/teamMember/', '/uploadTest/'),
    { method: 'POST', body },
  );
  expect(uploaded.status).toBe(201);
  const { assetId } = await uploaded.json<{ assetId: string }>();
  expect(await (await env.PUBLIC_FILES.get(assetId))?.text()).toBe(
    'Uploaded at the Actor.',
  );
});
