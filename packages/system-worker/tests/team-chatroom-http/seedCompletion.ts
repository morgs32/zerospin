import { mediaLibraryStorage } from '@zerospin/media-library/server';
import { createServerClient } from '@zerospin/sdk/server';
import { env } from 'cloudflare:workers';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

import { getNativeSystemApi } from '../../src/getNativeSystemApi/getNativeSystemApi.ts';
import { getAggregateVersionChain } from '../../src/ownerOperations/releaseRepoNamespaces.ts';
import { getInstanceSystemId } from '../../src/workerConfiguration/getInstanceSystemId.ts';

import { teamV1 } from './system.ts';

it('reports the failed welcome file after foreground continuations and retains the successful send', async () => {
  if (!env.ZEROSPIN_SECRET_KEY) {
    throw new Error('Fixture Instance secret is missing');
  }
  const url = 'https://api.team-chatroom.zerospin.localhost';
  const instance = createServerClient({
    url,
    secretKey: env.ZEROSPIN_SECRET_KEY,
  });
  const api = getNativeSystemApi(getInstanceSystemId());
  await env.PUBLIC_FILES.put(
    'teams/red/mat_msg_welcome-1',
    'Conflicting source',
    { customMetadata: { source: 'originals/another/file' } },
  );
  vi.stubEnv('TEAM_RED_CLERK_USER_ID', 'user_alice');
  vi.stubEnv('TEAM_BLUE_CLERK_USER_ID', 'user_bob');
  vi.stubEnv('ZEROSPIN_SYSTEM_URL', url);
  vi.stubEnv('ZEROSPIN_SECRET_KEY', env.ZEROSPIN_SECRET_KEY);
  // workerd provides the real fixture bucket. The two Node filesystem reads supply its sample files.
  vi.doMock('@zerospin/media-library/local', () => ({
    localMediaLibraryStorage: () => mediaLibraryStorage(env),
  }));
  vi.doMock('node:fs', () => ({
    openAsBlob: async (file: URL) =>
      new Blob([
        file.pathname.endsWith('.txt')
          ? 'Hello Team'
          : new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
      ]),
  }));
  try {
    // oxlint-disable-next-line eslint/no-restricted-imports -- Run the actual CLI seed program in the workerd fixture.
    const { seeds } =
      await import('../../../../examples/team-chatroom/src/zerospin/seedTeams.ts');
    await expect(Effect.runPromise(seeds(api))).rejects.toThrow(
      'Welcome attachment is not ready: sample.png',
    );
    const rows = await instance
      .getAggregateApi(teamV1, 'red')
      .welcomeAttachments({ messageId: 'msg_welcome' });
    expect(rows.result).toEqual({
      _tag: 'Success',
      success: [
        { assetId: 'sample.txt', status: 'ready' },
        { assetId: 'sample.png', status: 'failed' },
      ],
    });
    const history = await Effect.runPromise(
      getAggregateVersionChain({
        key: {
          systemId: getInstanceSystemId(),
          aggregateName: 'team',
          aggregateVersion: 1,
          aggregateId: 'red',
        },
      }),
    );
    const evaluated = await history.getEvaluatedCommandPage({ afterIndex: 0 });
    if (evaluated.result._tag !== 'Success') {
      expect.fail(evaluated.result.failure.message);
    }
    expect(
      evaluated.result.success.rows.find(
        row => row.commandName === 'sendMessage',
      )?.outcome.result._tag,
    ).toBe('Success');
  } finally {
    vi.doUnmock('node:fs');
    vi.doUnmock('@zerospin/media-library/local');
    vi.unstubAllEnvs();
  }
});
