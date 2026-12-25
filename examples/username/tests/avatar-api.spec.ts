import * as Effect from 'effect/Effect';
import { describe, expect, it, vi } from 'vitest';

import avatarApi from '../src/avatarApi.ts';

const reserveAsset = vi.fn(() =>
  Effect.fail({ code: 'command-admission-uncertain' }),
);
vi.mock('@zerospin/sdk/server', () => ({
  makeSystemApi: () => ({
    getAggregateApi: () => ({
      queries: {
        currentAvatar: () => Effect.fail({ code: 'release-query-failed' }),
        userExists: () => Effect.succeed({ _tag: 'Success', success: true }),
      },
    }),
    getServiceApi: () => ({ actors: { system: () => ({ reserveAsset }) } }),
  }),
}));

const url =
  'https://example.org/avatar/ast_1c89bf50-bf79-4365-bee4-eb42a580dec6';
const env = {
  USERNAME_SYSTEM_URL: 'https://example.org',
  AVATARS: { get: vi.fn(), put: vi.fn(), head: vi.fn() },
};

describe('Avatar API transport', () => {
  it('reports unavailable reads without accessing the bucket', async () => {
    const response = await avatarApi.fetch(new Request(url), env);
    expect(response.status).toBe(503);
    expect(env.AVATARS.get).not.toHaveBeenCalled();
  });
  it('leaves an uncertain reservation alone without uploading', async () => {
    const response = await avatarApi.fetch(
      new Request(url, {
        method: 'PUT',
        headers: { 'Content-Length': '3', 'Content-Type': 'image/jpeg' },
        body: new Uint8Array([255, 216, 255]),
      }),
      env,
    );
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('unknown');
    expect(reserveAsset).toHaveBeenCalledTimes(1);
    expect(env.AVATARS.put).not.toHaveBeenCalled();
  });
});
