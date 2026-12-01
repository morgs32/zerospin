import { getOwnerReleaseBindingName } from '@zerospin/core/system/ownerReleaseDeployment';
import { prefixId } from '@zerospin/sdk/browser';
import { createExecutionContext, SELF } from 'cloudflare:test';
import { env, withEnv } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { beforeAll, expect, it, vi } from 'vitest';

import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import SystemWorker from '../../src/SystemWorker.ts';

import { system } from './system.ts';

declare global {
  namespace Cloudflare {
    interface Env {
      PUBLIC_FILES: R2Bucket;
      TEST_CLERK_SESSIONS: { alice: string; bob: string; expired: string };
    }
  }
}

const api = getNativeSystemApi('sys_teamchatfiles');
const teamV1 = system.aggregates.team.releases[1];
const assetId = 'sample.txt';

function teamFile(team: string, cookie?: string, requestedAsset = assetId) {
  return new Request(
    `https://team-chat.zerospin.localhost/zerospin/actor/team/1/${team}/teamMember/1/files/${requestedAsset}`,
    { headers: cookie ? { Cookie: cookie } : {} },
  );
}

async function changeMembership(
  contractName: 'addTeamMember' | 'removeTeamMember',
  aggregateId: string,
  userId: string,
) {
  const outcome = await Effect.runPromise(
    api.executeAggregateCommand(teamV1, {
      aggregateId,
      contractName,
      payload: { userId },
    }),
  );
  expect(outcome.result._tag).toBe('Success');
}

function sendMessage(senderUserId: string, body: string) {
  return Effect.runPromise(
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
}

beforeAll(async () => {
  await Effect.runPromise(api.acceptSystemSpec());
  await Effect.runPromise(api.initialize());
  await env.PUBLIC_FILES.put(assetId, 'A file for Red.', {
    httpMetadata: { contentType: 'text/plain' },
  });
});

async function expectDenied(request: Request, status: 401 | 404) {
  const serveMediaFile = vi.fn(() => new Response(null, { status: 503 }));
  const binding = getOwnerReleaseBindingName({
    serviceName: 'attachments',
    serviceVersion: 1,
  });
  await withEnv({ ...env, [binding]: { serveMediaFile } }, async () => {
    const worker = new SystemWorker(createExecutionContext(), env);
    const response = await worker.fetch(request);
    expect(response.status).toBe(status);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  });
  expect(serveMediaFile).not.toHaveBeenCalled();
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
  await changeMembership('addTeamMember', 'red', 'user_alice');
  await changeMembership('addTeamMember', 'red', 'user_alice');
  await changeMembership('addTeamMember', 'blue', 'user_bob');
  expect((await sendMessage('user_bob', 'Team files')).result._tag).toBe(
    'Failure',
  );
  await expectDenied(teamFile('red', alice), 404);
  expect((await sendMessage('user_alice', 'Team files')).result._tag).toBe(
    'Success',
  );
  expect((await sendMessage('user_alice', 'Team files')).result._tag).toBe(
    'Success',
  );
  expect(
    (await sendMessage('user_alice', 'Different message')).result._tag,
  ).toBe('Failure');

  const response = await SELF.fetch(teamFile('red', alice));
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('text/plain');
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(await response.text()).toBe('A file for Red.');
  await expectDenied(teamFile('red', alice, 'unattached.txt'), 404);

  for (const team of ['red', 'blue']) {
    await expectDenied(teamFile(team, bob), 404);
  }

  await changeMembership('removeTeamMember', 'red', 'user_alice');
  await expectDenied(teamFile('red', alice), 404);
});
