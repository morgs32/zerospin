import type { ICommandOutcome } from '@zerospin/sdk';
import * as Effect from 'effect/Effect';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import avatarApi from '../src/avatarApi.ts';

const reserveAsset = vi.fn<
  () => Effect.Effect<ICommandOutcome, { code: string }>
>(() => Effect.fail({ code: 'command-admission-uncertain' }));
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

const makeUploadRequest = () =>
  new Request(url, {
    method: 'PUT',
    headers: { 'Content-Length': '3', 'Content-Type': 'image/jpeg' },
    body: new Uint8Array([255, 216, 255]),
  });

describe('Avatar API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reports unavailable reads without accessing the bucket', async () => {
    const response = await avatarApi.fetch(new Request(url), env);
    expect(response.status).toBe(503);
    expect(env.AVATARS.get).not.toHaveBeenCalled();
  });
  it('leaves an uncertain reservation alone without uploading', async () => {
    const response = await avatarApi.fetch(makeUploadRequest(), env);
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('unknown');
    expect(reserveAsset).toHaveBeenCalledTimes(1);
    expect(env.AVATARS.put).not.toHaveBeenCalled();
  });
  it('returns a finalized reservation conflict without uploading', async () => {
    reserveAsset.mockReturnValueOnce(
      Effect.succeed<ICommandOutcome>({
        _tag: 'Failure',
        failure: {
          _tag: 'ZerospinError',
          code: 'asset-reservation-conflict',
          message: 'This file ID is already reserved for a different upload',
          status: 409,
          extra: null,
        },
        finalizedAt: new Date(1000),
      }),
    );
    const response = await avatarApi.fetch(makeUploadRequest(), env);
    expect(response.status).toBe(409);
    expect(await response.text()).toBe(
      'This file ID is already reserved for a different upload',
    );
    expect(env.AVATARS.put).not.toHaveBeenCalled();
  });
});
