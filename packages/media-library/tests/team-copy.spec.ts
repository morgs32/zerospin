import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { localMediaLibraryStorage } from '@zerospin/media-library/local';
import {
  makeMediaLibrary,
  mediaLibraryStorage,
  MediaLibraryStorage,
} from '@zerospin/media-library/server';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';

it('conditionally copies an owned original, and recognizes the destination after original deletion', async () => {
  const persistTo = await mkdtemp(join(tmpdir(), 'team-copy-'));
  const layer = localMediaLibraryStorage({
    bucketName: 'files',
    bucketBinding: 'FILES',
    persistTo,
  });
  const library = makeMediaLibrary({
    bucketBinding: 'FILES',
    maxBytes: 100,
    acceptedContentTypes: ['text/plain'],
  });
  const source = { userId: 'alice', assetId: 'one' };
  const destination = { teamId: 'red', attachmentId: 'welcome-0' };
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* library.storeOriginal(
          source,
          new File(['Welcome'], 'sample.txt', { type: 'text/plain' }),
        );
        expect(
          yield* library.copyToTeam(source, destination, () =>
            Promise.resolve(false),
          ),
        ).toBe('failed');
        const copies = yield* Effect.all(
          [0, 1].map(() =>
            library.copyToTeam(source, destination, () =>
              Promise.resolve(true),
            ),
          ),
          { concurrency: 'unbounded' },
        );
        expect(copies).toEqual(['ready', 'ready']);
        const storage = yield* MediaLibraryStorage;
        const delayedDestination = { teamId: 'red', attachmentId: 'welcome-1' };
        const resumed = yield* library.copyToTeam(
          source,
          delayedDestination,
          async () => {
            await Effect.runPromise(
              Effect.gen(function* () {
                yield* library.copyToTeam(source, delayedDestination, () =>
                  Promise.resolve(true),
                );
                yield* library.deleteOriginal(source);
              }).pipe(Effect.provideService(MediaLibraryStorage, storage)),
            );
            return true;
          },
        );
        expect(resumed).toBe('ready');
        expect(
          yield* library.copyToTeam(
            { ...source, assetId: '\uD800' },
            destination,
            () => Promise.resolve(true),
          ),
        ).toBe('failed');
        yield* library.deleteOriginal(source);
        expect(
          yield* library.copyToTeam(source, destination, () =>
            Promise.reject(new Error('unexpected ownership lookup')),
          ),
        ).toBe('ready');
        expect(
          yield* library.copyToTeam(
            { ...source, userId: 'bob' },
            destination,
            () => Promise.resolve(true),
          ),
        ).toBe('failed');
        const reply = yield* library.teamFile(destination);
        expect(yield* Effect.promise(() => reply.text())).toBe('Welcome');
      }).pipe(Effect.provide(layer)),
    );
  } finally {
    await rm(persistTo, { recursive: true, force: true });
  }
});

it('signs a cross-account conditional Team copy with the source identity alongside the bytes', async () => {
  const library = makeMediaLibrary({
    bucketBinding: 'FILES',
    maxBytes: 64,
    acceptedContentTypes: ['text/plain'],
  });
  const requests: Request[] = [];
  const fetchR2 = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async input => {
      const request = new Request(input);
      requests.push(request);
      switch (request.method) {
        case 'HEAD':
          return new Response(null, { status: 404 });
        case 'GET':
          return new Response('from Alice', {
            headers: { 'content-type': 'text/plain' },
          });
        case 'PUT':
          return new Response(null, { status: 200 });
        default:
          throw new Error('Unexpected R2 operation');
      }
    });
  try {
    const status = await Effect.runPromise(
      library
        .copyToTeam(
          { userId: 'alice', assetId: 'one' },
          { teamId: 'red', attachmentId: 'welcome' },
          () => Promise.resolve(true),
        )
        .pipe(
          Effect.provide(
            mediaLibraryStorage({
              R2_ENDPOINT: 'https://customer.r2.cloudflarestorage.com',
              R2_BUCKET: 'files',
              R2_ACCESS_KEY_ID: 'test-access',
              R2_SECRET_ACCESS_KEY: 'test-secret',
            }),
          ),
        ),
    );
    expect(status).toBe('ready');
    expect(
      requests.map(request => [request.method, new URL(request.url).pathname]),
    ).toEqual([
      ['HEAD', '/files/teams/red/welcome'],
      ['GET', '/files/originals/alice/one'],
      ['PUT', '/files/teams/red/welcome'],
    ]);
    const write = requests.at(-1)!;
    expect(write.headers.get('if-none-match')).toBe('*');
    expect(write.headers.get('x-amz-meta-source')).toBe('originals/alice/one');
    expect(write.headers.get('authorization')).toMatch(
      /AWS4-HMAC-SHA256 Credential=test-access\/.+\/auto\/s3\/aws4_request, SignedHeaders=[^,]*if-none-match[^,]*x-amz-meta-source/,
    );
    expect(await write.text()).toBe('from Alice');
  } finally {
    fetchR2.mockRestore();
  }
});
